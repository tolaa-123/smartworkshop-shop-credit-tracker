<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Shop extends Model
{
    protected $fillable = ['name', 'phone', 'address', 'currency'];
    public function users(): BelongsToMany { return $this->belongsToMany(User::class)->withPivot('role')->withTimestamps(); }
    public function customers(): HasMany { return $this->hasMany(Customer::class); }
    public function purchases(): HasMany { return $this->hasMany(CreditPurchase::class); }
}
