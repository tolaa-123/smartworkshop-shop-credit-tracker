<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
return new class extends Migration {
    public function up(): void {
        Schema::create('purchase_notifications', function (Blueprint $table) {
            $table->id();
            $table->foreignId('credit_purchase_id')->constrained()->cascadeOnDelete();
            $table->string('recipient_type', 20);
            $table->string('channel', 10);
            $table->string('destination')->nullable();
            $table->string('event', 30);
            $table->string('status', 20);
            $table->string('error', 500)->nullable();
            $table->timestamps();
            $table->index(['credit_purchase_id','created_at']);
        });
    }
    public function down(): void { Schema::dropIfExists('purchase_notifications'); }
};
