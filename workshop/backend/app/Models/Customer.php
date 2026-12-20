<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Customer extends Model
{
    protected $fillable = ['shop_id', 'name', 'phone', 'email', 'notification_channel', 'notes'];
    public function shop(): BelongsTo { return $this->belongsTo(Shop::class); }
    public function purchases(): HasMany { return $this->hasMany(CreditPurchase::class); }
}
