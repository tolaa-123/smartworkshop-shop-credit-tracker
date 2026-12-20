<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class ContactOtp extends Model
{
    protected $fillable = ['identifier', 'channel', 'purpose', 'code_hash', 'reset_token_hash', 'expires_at', 'verified_at', 'attempts'];
    protected function casts(): array { return ['expires_at' => 'datetime', 'verified_at' => 'datetime']; }
}
