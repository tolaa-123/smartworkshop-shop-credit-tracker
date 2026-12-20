<?php

namespace App\Services;

use App\Models\CreditPurchase;
use App\Models\PurchaseNotification;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Throwable;

class PurchaseReceiptDelivery
{
    public function sendForPurchase(CreditPurchase $purchase, string $event = 'purchase'): array
    {
        $purchase->loadMissing(['customer', 'shop.users', 'items', 'payments']);
        $total = $purchase->items->sum(fn ($i) => (int) round((float) $i->quantity * (float) $i->unit_cost * 100));
        $paid = $purchase->payments->sum(fn ($p) => (int) round((float) $p->amount * 100));
        $balance = $total - $paid;
        $lines = [
            "Credora - {$event} confirmation",
            "Shop: {$purchase->shop->name}",
            "Buyer: {$purchase->customer->name}",
            "Receipt: {$purchase->purchase_number}",
            "Date: {$purchase->purchase_date->toDateString()}",
            'Items:',
        ];
        foreach ($purchase->items as $item) {
            $line = (int) round((float) $item->quantity * (float) $item->unit_cost * 100);
            $lines[] = "- {$item->material_name}: {$item->quantity} {$item->measurement_unit} x {$item->unit_cost} = " . number_format($line / 100, 2) . ' ETB';
        }
        $lines[] = 'Total purchase: ' . number_format($total / 100, 2) . ' ETB';
        $lines[] = 'Total paid: ' . number_format($paid / 100, 2) . ' ETB';
        $lines[] = 'Remaining balance: ' . number_format($balance / 100, 2) . ' ETB';
        $lines[] = 'Thank you.';
        $message = implode("\n", $lines);
        $results = [];

        $customer = $purchase->customer;
        $channel = $customer->notification_channel ?: ($customer->email ? 'email' : 'sms');
        $destination = $channel === 'email' ? $customer->email : $customer->phone;
        $results[] = $this->deliver($purchase, 'buyer', $channel, $destination, $message, $event);

        // Notify shop contact by SMS and each linked staff member by email where configured.
        if ($purchase->shop->phone) {
            $results[] = $this->deliver($purchase, 'shop', 'sms', $purchase->shop->phone, $message, $event);
        }
        foreach ($purchase->shop->users as $user) {
            if ($user->email) {
                $results[] = $this->deliver($purchase, 'shop', 'email', $user->email, $message, $event);
            }
        }
        return $results;
    }

    private function deliver(CreditPurchase $purchase, string $recipientType, string $channel, ?string $destination, string $message, string $event): array
    {
        $status = 'failed';
        $error = null;
        try {
            if (!$destination) {
                throw new \RuntimeException("No {$channel} contact is saved for {$recipientType}.");
            }
            if ($channel === 'email') {
                Mail::raw($message, fn ($mail) => $mail->to($destination)->subject('Purchase and payment statement - ' . $purchase->purchase_number));
            } else {
                $endpoint = config('sms.endpoint');
                $token = config('sms.token');
                if (!$endpoint || !$token) throw new \RuntimeException('SMS gateway is not configured.');
                $response = Http::withToken($token)->acceptJson()->post($endpoint, ['to' => $destination, 'message' => $message, 'sender' => config('sms.sender')]);
                if (!$response->successful()) throw new \RuntimeException('SMS gateway rejected the message (HTTP ' . $response->status() . ').');
            }
            $status = 'accepted';
        } catch (Throwable $e) {
            $error = mb_substr($e->getMessage(), 0, 500);
        }
        PurchaseNotification::create([
            'credit_purchase_id' => $purchase->id, 'recipient_type' => $recipientType,
            'channel' => $channel, 'destination' => $destination,
            'event' => $event, 'status' => $status, 'error' => $error,
        ]);
        return ['recipient' => $recipientType, 'channel' => $channel, 'status' => $status, 'error' => $error];
    }
}
