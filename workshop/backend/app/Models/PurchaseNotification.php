<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class PurchaseNotification extends Model
{
    protected $fillable = ['credit_purchase_id','recipient_type','channel','destination','event','status','error'];
}
