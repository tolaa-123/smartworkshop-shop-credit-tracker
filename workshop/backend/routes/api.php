<?php

use App\Http\Controllers\Api\AuthController;
use App\Http\Controllers\Api\CreditPurchaseController;
use Illuminate\Support\Facades\Route;

Route::prefix('auth')->middleware('throttle:10,1')->group(function () {
    Route::post('/register/request-otp', [AuthController::class, 'requestRegistrationOtp']);
    Route::post('/register/verify-otp', [AuthController::class, 'verifyRegistrationOtp']);
    Route::post('/login', [AuthController::class, 'login']);
    Route::post('/password/request-otp', [AuthController::class, 'requestPasswordOtp']);
    Route::post('/password/verify-otp', [AuthController::class, 'verifyPasswordOtp']);
    Route::post('/password/reset', [AuthController::class, 'resetPassword']);
});
Route::middleware('auth:sanctum')->group(function () {
    Route::post('/auth/logout', [AuthController::class, 'logout']);
    Route::get('/auth/me', fn (\Illuminate\Http\Request $request) => response()->json(['user' => ['id' => $request->user()->id, 'name' => $request->user()->name, 'email' => $request->user()->email, 'phone' => $request->user()->phone]]));
    Route::prefix('shops/{shopId}')->group(function () {
        Route::get('/customers', [CreditPurchaseController::class, 'customers']);
        Route::post('/customers', [CreditPurchaseController::class, 'createCustomer']);
        Route::get('/purchases', [CreditPurchaseController::class, 'index']);
        Route::post('/purchases', [CreditPurchaseController::class, 'store']);
        Route::post('/purchases/{purchaseId}/payments', [CreditPurchaseController::class, 'recordPayment']);
        Route::get('/purchases/{purchaseId}/notifications', [CreditPurchaseController::class, 'notifications']);
    });
});
