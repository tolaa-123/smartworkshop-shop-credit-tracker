<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ContactOtp;
use App\Models\User;
use App\Services\OtpDelivery;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Throwable;

class AuthController extends Controller
{
    private function normalizeIdentifier(string $identifier): array
    {
        $identifier = trim($identifier);
        if (filter_var($identifier, FILTER_VALIDATE_EMAIL)) return [strtolower($identifier), 'email'];
        $digits = preg_replace('/[^0-9+]/', '', $identifier);
        if (str_starts_with($digits, '00')) $digits = '+' . substr($digits, 2);
        if (preg_match('/^09\d{8}$/', $digits)) $digits = '+251' . substr($digits, 1);
        elseif (preg_match('/^9\d{8}$/', $digits)) $digits = '+251' . $digits;
        elseif (preg_match('/^2519\d{8}$/', $digits)) $digits = '+' . $digits;
        if (!preg_match('/^\+[1-9]\d{7,14}$/', $digits)) {
            throw ValidationException::withMessages(['identifier' => 'Enter a valid email address or phone number in international format.']);
        }
        return [$digits, 'sms'];
    }

    private function deliverOtp(string $identifier, string $channel, string $purpose, OtpDelivery $delivery): void
    {
        $code = (string) random_int(100000, 999999);
        $otp = ContactOtp::create([
            'identifier' => $identifier, 'channel' => $channel, 'purpose' => $purpose,
            'code_hash' => Hash::make($code), 'expires_at' => now()->addMinutes(10), 'attempts' => 0,
        ]);
        try { $delivery->send($identifier, $channel, $code); }
        catch (Throwable $e) { $otp->delete(); report($e); throw ValidationException::withMessages(['identifier' => 'We could not send the verification code. Check the delivery configuration and try again.']); }
    }

    public function requestRegistrationOtp(Request $request, OtpDelivery $delivery): JsonResponse
    {
        $data = $request->validate(['name' => ['required','string','max:150'], 'identifier' => ['required','string','max:190'], 'password' => ['required','string','min:8','confirmed']]);
        [$identifier, $channel] = $this->normalizeIdentifier($data['identifier']);
        $exists = $channel === 'email' ? User::where('email', $identifier)->exists() : User::where('phone', $identifier)->exists();
        if ($exists) throw ValidationException::withMessages(['identifier' => 'An account already exists with this email or phone number.']);
        ContactOtp::where('identifier', $identifier)->where('purpose', 'register')->delete();
        // Store pending registration data encrypted in cache; password is never stored in the OTP table.
        cache()->put('pending-registration:' . hash('sha256', $identifier), [
            'name' => $data['name'], 'identifier' => $identifier, 'channel' => $channel, 'password' => encrypt($data['password']),
        ], now()->addMinutes(15));
        $this->deliverOtp($identifier, $channel, 'register', $delivery);
        return response()->json(['message' => 'Verification code sent.', 'channel' => $channel, 'destination' => $this->mask($identifier, $channel)]);
    }

    public function verifyRegistrationOtp(Request $request): JsonResponse
    {
        $data = $request->validate(['identifier' => ['required','string'], 'otp' => ['required','digits:6']]);
        [$identifier, $channel] = $this->normalizeIdentifier($data['identifier']);
        $pending = cache()->get('pending-registration:' . hash('sha256', $identifier));
        if (!$pending) throw ValidationException::withMessages(['otp' => 'Registration expired. Request a new verification code.']);
        $otp = $this->validOtp($identifier, 'register', $data['otp']);
        $user = DB::transaction(function () use ($pending, $otp, $channel) {
            $user = User::create([
                'name' => $pending['name'], 'email' => $channel === 'email' ? $pending['identifier'] : null,
                'phone' => $channel === 'sms' ? $pending['identifier'] : null,
                'password' => decrypt($pending['password']),
                'email_verified_at' => $channel === 'email' ? now() : null,
                'phone_verified_at' => $channel === 'sms' ? now() : null,
            ]);
            $otp->update(['verified_at' => now()]);
            return $user;
        });
        cache()->forget('pending-registration:' . hash('sha256', $identifier));
        return response()->json(['token' => $user->createToken('web')->plainTextToken, 'user' => $this->userData($user)], 201);
    }

    public function login(Request $request): JsonResponse
    {
        $data = $request->validate(['identifier' => ['required','string'], 'password' => ['required','string']]);
        [$identifier, $channel] = $this->normalizeIdentifier($data['identifier']);
        $user = $channel === 'email' ? User::where('email', $identifier)->first() : User::where('phone', $identifier)->first();
        if (!$user || !Hash::check($data['password'], $user->password)) throw ValidationException::withMessages(['identifier' => 'The supplied credentials are incorrect.']);
        if (($channel === 'email' && !$user->email_verified_at) || ($channel === 'sms' && !$user->phone_verified_at)) throw ValidationException::withMessages(['identifier' => 'Verify your email address or phone number before signing in.']);
        return response()->json(['token' => $user->createToken('web')->plainTextToken, 'user' => $this->userData($user)]);
    }

    public function requestPasswordOtp(Request $request, OtpDelivery $delivery): JsonResponse
    {
        $data = $request->validate(['identifier' => ['required','string']]);
        [$identifier, $channel] = $this->normalizeIdentifier($data['identifier']);
        $user = $channel === 'email' ? User::where('email', $identifier)->first() : User::where('phone', $identifier)->first();
        // Same response whether or not the account exists, to avoid account enumeration.
        if ($user) {
            ContactOtp::where('identifier', $identifier)->where('purpose', 'password_reset')->delete();
            $this->deliverOtp($identifier, $channel, 'password_reset', $delivery);
        }
        return response()->json(['message' => 'If an account matches this contact, a reset code has been sent.']);
    }

    public function verifyPasswordOtp(Request $request): JsonResponse
    {
        $data = $request->validate(['identifier' => ['required','string'], 'otp' => ['required','digits:6']]);
        [$identifier] = $this->normalizeIdentifier($data['identifier']);
        $otp = $this->validOtp($identifier, 'password_reset', $data['otp']);
        $token = Str::random(64);
        $otp->update(['verified_at' => now(), 'reset_token_hash' => Hash::make($token)]);
        return response()->json(['reset_token' => $token]);
    }

    public function resetPassword(Request $request): JsonResponse
    {
        $data = $request->validate(['identifier' => ['required','string'], 'reset_token' => ['required','string'], 'password' => ['required','string','min:8','confirmed']]);
        [$identifier, $channel] = $this->normalizeIdentifier($data['identifier']);
        $otp = ContactOtp::where('identifier', $identifier)->where('purpose', 'password_reset')->whereNotNull('verified_at')->where('expires_at', '>', now())->latest()->first();
        if (!$otp || !$otp->reset_token_hash || !Hash::check($data['reset_token'], $otp->reset_token_hash)) throw ValidationException::withMessages(['reset_token' => 'The password reset session is invalid or expired.']);
        $user = $channel === 'email' ? User::where('email', $identifier)->firstOrFail() : User::where('phone', $identifier)->firstOrFail();
        $user->password = $data['password'];
        $user->save();
        $user->tokens()->delete();
        $otp->delete();
        return response()->json(['message' => 'Password updated successfully.']);
    }

    public function logout(Request $request): JsonResponse
    {
        $request->user()->currentAccessToken()?->delete();
        return response()->json(['message' => 'Signed out.']);
    }

    private function validOtp(string $identifier, string $purpose, string $code): ContactOtp
    {
        $otp = ContactOtp::where('identifier', $identifier)->where('purpose', $purpose)->whereNull('verified_at')->where('expires_at', '>', now())->latest()->first();
        if (!$otp || $otp->attempts >= 5) throw ValidationException::withMessages(['otp' => 'The code is invalid or expired. Request a new code.']);
        if (!Hash::check($code, $otp->code_hash)) { $otp->increment('attempts'); throw ValidationException::withMessages(['otp' => 'The verification code is incorrect.']); }
        return $otp;
    }

    private function mask(string $identifier, string $channel): string
    {
        return $channel === 'email' ? preg_replace('/(^.).*(@.*$)/', '$1***$2', $identifier) : substr($identifier, 0, 4) . '******' . substr($identifier, -2);
    }
    private function userData(User $user): array { return ['id' => $user->id, 'name' => $user->name, 'email' => $user->email, 'phone' => $user->phone]; }
}
