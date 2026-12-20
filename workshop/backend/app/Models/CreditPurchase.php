<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class CreditPurchase extends Model
{
    protected $fillable = ['shop_id', 'customer_id', 'purchase_number', 'purchase_date', 'notes', 'status'];
    protected $casts = ['purchase_date' => 'date'];
    public function shop(): BelongsTo { return $this->belongsTo(Shop::class); }
    public function customer(): BelongsTo { return $this->belongsTo(Customer::class); }
    public function items(): HasMany { return $this->hasMany(PurchaseItem::class); }
    public function payments(): HasMany { return $this->hasMany(Payment::class); }
    public function getTotalAttribute(): string { return (string) $this->items->sum(fn ($item) => (float)$item->quantity * (float)$item->unit_cost); }
    public function getPaidAttribute(): string { return (string) $this->payments->sum(fn ($payment) => (float)$payment->amount); }
    public function getBalanceAttribute(): string { return number_format((float)$this->total - (float)$this->paid, 2, '.', ''); }
}
