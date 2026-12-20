<?php

namespace App\Services;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use RuntimeException;

class OtpDelivery
{
    public function send(string $identifier, string $channel, string $code): void
    {
        $message = "Your Credora verification code is {$code}. It expires in 10 minutes. Do not share this code.";
        if ($channel === 'email') {
            Mail::raw($message, function ($mail) use ($identifier) {
                $mail->to($identifier)->subject('Your Credora verification code');
            });
            return;
        }

        $endpoint = config('sms.endpoint');
        $token = config('sms.token');
        if (!$endpoint || !$token) {
            throw new RuntimeException('SMS delivery is not configured. Set SMS_API_URL and SMS_API_TOKEN in the backend environment.');
        }
        $response = Http::withToken($token)->acceptJson()->post($endpoint, [
            'to' => $identifier,
            'message' => $message,
            'sender' => config('sms.sender'),
        ]);
        if (!$response->successful()) {
            throw new RuntimeException('The SMS provider could not deliver the verification code.');
        }
    }
}
