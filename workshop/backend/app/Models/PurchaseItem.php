<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class PurchaseItem extends Model
{
    protected $fillable = ['credit_purchase_id', 'material_name', 'quantity', 'measurement_unit', 'unit_cost', 'purchased_at'];
    protected $casts = ['quantity' => 'decimal:3', 'unit_cost' => 'decimal:2', 'purchased_at' => 'date'];
    public function purchase(): BelongsTo { return $this->belongsTo(CreditPurchase::class, 'credit_purchase_id'); }
}
