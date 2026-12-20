<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\CreditPurchase;
use App\Models\Customer;
use App\Models\Payment;
use App\Models\PurchaseItem;
use App\Models\Shop;
use App\Models\PurchaseNotification;
use App\Services\PurchaseReceiptDelivery;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class CreditPurchaseController extends Controller
{
    private function ensureShopAccess(Request $request, int $shopId): void
    {
        abort_unless($request->user()->shops()->where('shops.id', $shopId)->exists(), 403, 'You do not have access to this shop.');
    }

    public function customers(Request $request, int $shopId): JsonResponse
    {
        $this->ensureShopAccess($request, $shopId);
        return response()->json(['data' => Customer::where('shop_id', $shopId)->orderBy('name')->get()]);
    }

    public function createCustomer(Request $request, int $shopId): JsonResponse
    {
        $this->ensureShopAccess($request, $shopId);
        $data = $request->validate([
            'name' => ['required', 'string', 'max:150'],
            'phone' => ['nullable', 'string', 'max:30'],
            'email' => ['nullable', 'email', 'max:255'],
            'notification_channel' => ['required', 'in:email,sms'],
            'notes' => ['nullable', 'string', 'max:5000'],
        ]);
        if ($data['notification_channel'] === 'email' && empty($data['email'])) {
            throw ValidationException::withMessages(['email' => 'An email address is required for email receipts.']);
        }
        if ($data['notification_channel'] === 'sms' && empty($data['phone'])) {
            throw ValidationException::withMessages(['phone' => 'A phone number is required for SMS receipts.']);
        }
        $customer = Customer::create(['shop_id' => $shopId] + $data);
        return response()->json(['data' => $customer], 201);
    }

    public function store(Request $request, int $shopId): JsonResponse
    {
        $this->ensureShopAccess($request, $shopId);
        $data = $request->validate([
            'customer_id' => ['required', 'integer', 'exists:customers,id'],
            'purchase_date' => ['required', 'date'],
            'notes' => ['nullable', 'string', 'max:5000'],
            'items' => ['required', 'array', 'min:1'],
            'items.*.material_name' => ['required', 'string', 'max:150'],
            'items.*.quantity' => ['required', 'numeric', 'gt:0', 'max:999999999'],
            'items.*.measurement_unit' => ['required', 'string', 'max:30'],
            'items.*.unit_cost' => ['required', 'numeric', 'gt:0', 'max:999999999'],
            'items.*.purchased_at' => ['required', 'date'],
            'initial_payment' => ['nullable', 'numeric', 'gte:0'],
            'payment_method' => ['nullable', 'in:cash,bank_transfer,mobile_money,other'],
        ]);

        $customer = Customer::where('shop_id', $shopId)->findOrFail($data['customer_id']);
        $totalCents = 0;
        foreach ($data['items'] as $item) {
            // Round each material line to two decimal places before adding it to the purchase total.
            $lineCents = (int) round(((float) $item['quantity'] * (float) $item['unit_cost']) * 100, 0, PHP_ROUND_HALF_UP);
            $totalCents += $lineCents;
        }
        $initialPaymentCents = (int) round(((float) ($data['initial_payment'] ?? 0)) * 100, 0, PHP_ROUND_HALF_UP);
        if ($initialPaymentCents > $totalCents) {
            throw ValidationException::withMessages(['initial_payment' => 'Initial payment cannot exceed the purchase total.']);
        }

        $purchase = DB::transaction(function () use ($request, $shopId, $customer, $data, $initialPaymentCents) {
            $purchase = CreditPurchase::create([
                'shop_id' => $shopId,
                'customer_id' => $customer->id,
                'purchase_number' => 'PUR-' . now()->format('YmdHis') . '-' . Str::upper(Str::random(5)),
                'purchase_date' => $data['purchase_date'],
                'notes' => $data['notes'] ?? null,
                'status' => 'open',
            ]);
            foreach ($data['items'] as $item) {
                $purchase->items()->create($item);
            }
            if ($initialPaymentCents > 0) {
                $purchase->payments()->create([
                    'recorded_by' => $request->user()->id,
                    'amount' => number_format($initialPaymentCents / 100, 2, '.', ''),
                    'payment_method' => $data['payment_method'] ?? 'cash',
                    'payment_date' => now(),
                ]);
            }
            return $purchase;
        });

        $purchase = $purchase->fresh(['customer', 'shop.users', 'items', 'payments']);
        $delivery = app(PurchaseReceiptDelivery::class)->sendForPurchase($purchase, 'purchase');
        return response()->json(['data' => $this->present($purchase), 'notifications' => $delivery], 201);
    }

    public function index(Request $request, int $shopId): JsonResponse
    {
        $this->ensureShopAccess($request, $shopId);
        $purchases = CreditPurchase::with(['customer', 'items', 'payments'])
            ->where('shop_id', $shopId)->latest('purchase_date')->paginate(25);
        return response()->json(['data' => $purchases->getCollection()->map(fn ($p) => $this->present($p)), 'meta' => [
            'current_page' => $purchases->currentPage(), 'last_page' => $purchases->lastPage(), 'total' => $purchases->total(),
        ]]);
    }

    public function recordPayment(Request $request, int $shopId, int $purchaseId): JsonResponse
    {
        $this->ensureShopAccess($request, $shopId);
        $data = $request->validate([
            'amount' => ['required', 'numeric', 'gt:0', 'max:999999999'],
            'payment_method' => ['required', 'in:cash,bank_transfer,mobile_money,other'],
            'payment_date' => ['required', 'date'],
            'reference' => ['nullable', 'string', 'max:100'],
            'note' => ['nullable', 'string', 'max:2000'],
        ]);

        $purchase = DB::transaction(function () use ($request, $shopId, $purchaseId, $data) {
            // Lock the purchase row so two simultaneous payments cannot both spend the same balance.
            $purchase = CreditPurchase::where('shop_id', $shopId)->whereKey($purchaseId)->lockForUpdate()->firstOrFail();
            $purchase->load(['items', 'payments']);
            $totalCents = $purchase->items->sum(fn ($item) => (int) round((float)$item->quantity * (float)$item->unit_cost * 100));
            $paidCents = $purchase->payments->sum(fn ($payment) => (int) round((float)$payment->amount * 100));
            $amountCents = (int) round((float)$data['amount'] * 100);
            if ($amountCents > $totalCents - $paidCents) {
                throw ValidationException::withMessages(['amount' => 'Payment exceeds the remaining balance.']);
            }
            $purchase->payments()->create([
                'recorded_by' => $request->user()->id,
                'amount' => number_format($amountCents / 100, 2, '.', ''),
                'payment_method' => $data['payment_method'],
                'payment_date' => $data['payment_date'],
                'reference' => $data['reference'] ?? null,
                'note' => $data['note'] ?? null,
            ]);
            return $purchase;
        });

        $purchase = $purchase->fresh(['customer', 'shop.users', 'items', 'payments']);
        $delivery = app(PurchaseReceiptDelivery::class)->sendForPurchase($purchase, 'payment');
        return response()->json(['data' => $this->present($purchase), 'notifications' => $delivery]);
    }

    public function notifications(Request $request, int $shopId, int $purchaseId): JsonResponse
    {
        $this->ensureShopAccess($request, $shopId);
        $purchase = CreditPurchase::where('shop_id', $shopId)->whereKey($purchaseId)->firstOrFail();
        return response()->json(['data' => PurchaseNotification::where('credit_purchase_id', $purchase->id)->latest()->get()]);
    }

    private function present(CreditPurchase $purchase): array
    {
        $totalCents = $purchase->items->sum(fn ($item) => (int) round((float)$item->quantity * (float)$item->unit_cost * 100));
        $paidCents = $purchase->payments->sum(fn ($payment) => (int) round((float)$payment->amount * 100));
        return [
            'id' => $purchase->id,
            'purchase_number' => $purchase->purchase_number,
            'purchase_date' => $purchase->purchase_date->toDateString(),
            'customer' => ['id' => $purchase->customer->id, 'name' => $purchase->customer->name, 'phone' => $purchase->customer->phone, 'email' => $purchase->customer->email, 'notification_channel' => $purchase->customer->notification_channel],
            'items' => $purchase->items->map(fn ($item) => [
                'id' => $item->id, 'material_name' => $item->material_name, 'quantity' => $item->quantity,
                'measurement_unit' => $item->measurement_unit, 'unit_cost' => $item->unit_cost,
                'purchased_at' => $item->purchased_at->toDateString(),
                'line_total' => number_format(((int) round((float)$item->quantity * (float)$item->unit_cost * 100)) / 100, 2, '.', ''),
            ]),
            'payments' => $purchase->payments->map(fn ($payment) => [
                'id' => $payment->id, 'amount' => $payment->amount, 'payment_method' => $payment->payment_method,
                'payment_date' => $payment->payment_date->toISOString(), 'reference' => $payment->reference,
            ]),
            'total' => number_format($totalCents / 100, 2, '.', ''),
            'paid' => number_format($paidCents / 100, 2, '.', ''),
            'balance' => number_format(($totalCents - $paidCents) / 100, 2, '.', ''),
            'status' => $totalCents === $paidCents ? 'paid' : ($paidCents > 0 ? 'partially_paid' : 'unpaid'),
        ];
    }
}
