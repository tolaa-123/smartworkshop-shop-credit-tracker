<?php

return [
    // Configure a transactional SMS gateway that accepts a Bearer token and JSON {to, message}.
    // Adapt OtpDelivery if your provider uses a different request contract.
    'endpoint' => env('SMS_API_URL'),
    'token' => env('SMS_API_TOKEN'),
    'sender' => env('SMS_SENDER', 'Credora'),
];
