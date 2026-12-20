<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('contact_otps', function (Blueprint $table) {
            $table->id();
            $table->string('identifier', 190)->index();
            $table->enum('channel', ['email', 'sms']);
            $table->enum('purpose', ['register', 'password_reset']);
            $table->string('code_hash');
            $table->string('reset_token_hash')->nullable();
            $table->timestamp('expires_at')->index();
            $table->timestamp('verified_at')->nullable();
            $table->unsignedTinyInteger('attempts')->default(0);
            $table->timestamps();
            $table->index(['identifier', 'purpose', 'created_at']);
        });
    }
    public function down(): void { Schema::dropIfExists('contact_otps'); }
};
