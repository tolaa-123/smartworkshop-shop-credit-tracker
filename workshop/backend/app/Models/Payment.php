<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class Payment extends Model
{
    protected $fillable = ['credit_purchase_id', 'recorded_by', 'amount', 'payment_method', 'payment_date', 'reference', 'note'];
    protected $casts = ['amount' => 'decimal:2', 'payment_date' => 'datetime'];
    public function purchase(): BelongsTo { return $this->belongsTo(CreditPurchase::class, 'credit_purchase_id'); }
    public function recorder(): BelongsTo { return $this->belongsTo(User::class, 'recorded_by'); }
}
