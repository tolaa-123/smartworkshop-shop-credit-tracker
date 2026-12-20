<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('credit_purchases', function (Blueprint $table) {
            $table->id();
            $table->foreignId('shop_id')->constrained()->restrictOnDelete();
            $table->foreignId('customer_id')->constrained()->restrictOnDelete();
            $table->string('purchase_number', 50);
            $table->date('purchase_date');
            $table->text('notes')->nullable();
            $table->string('status', 20)->default('open');
            $table->timestamps();
            $table->unique(['shop_id', 'purchase_number']);
            $table->index(['shop_id', 'customer_id', 'purchase_date']);
        });

        Schema::create('purchase_items', function (Blueprint $table) {
            $table->id();
            $table->foreignId('credit_purchase_id')->constrained()->restrictOnDelete();
            $table->string('material_name', 150);
            $table->decimal('quantity', 12, 3);
            $table->string('measurement_unit', 30);
            $table->decimal('unit_cost', 12, 2);
            $table->date('purchased_at');
            $table->timestamps();
            $table->index('credit_purchase_id');
        });

        Schema::create('payments', function (Blueprint $table) {
            $table->id();
            $table->foreignId('credit_purchase_id')->constrained()->restrictOnDelete();
            $table->foreignId('recorded_by')->constrained('users')->restrictOnDelete();
            $table->decimal('amount', 12, 2);
            $table->string('payment_method', 30)->default('cash');
            $table->dateTime('payment_date');
            $table->string('reference', 100)->nullable();
            $table->text('note')->nullable();
            $table->timestamps();
            $table->index(['credit_purchase_id', 'payment_date']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('payments');
        Schema::dropIfExists('purchase_items');
        Schema::dropIfExists('credit_purchases');
    }
};
