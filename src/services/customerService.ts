import { getDb, uid } from '@/database/db';

export async function createCustomer(input: { name: string; phone?: string; notes?: string }) {
  const name = input.name.trim();
  if (!name) throw new Error('Müşteri adı zorunludur.');
  const db = await getDb(); const id = uid(); const now = new Date().toISOString();
  await db.withExclusiveTransactionAsync(async (tx) => {
    await tx.runAsync('INSERT INTO customers(id,name,phone,notes,created_at,updated_at) VALUES(?,?,?,?,?,?)', id, name, input.phone?.trim() ?? '', input.notes?.trim() ?? '', now, now);
    await tx.runAsync(
      "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,?,?,?,?,'queued',?,?)",
      uid(), 'customer', id, 'create', JSON.stringify({ id, name, phone: input.phone?.trim() ?? '', notes: input.notes?.trim() ?? '', createdAt: now, updatedAt: now }), now, now, id, 10,
    );
  });
  return id;
}

export async function listCustomers() {
  const db = await getDb();
  return db.getAllAsync<any>(
    "SELECT c.id,c.name,c.phone,c.notes,c.created_at createdAt,MAX(0,COALESCE((SELECT SUM(ch.grand_total_minor) FROM checks ch WHERE ch.customer_id=c.id AND ch.status='completed'),0)-COALESCE((SELECT SUM(p.amount_minor) FROM payments p JOIN checks ch ON ch.id=p.check_id WHERE ch.customer_id=c.id AND ch.status='completed'),0)) balanceMinor,(SELECT COUNT(*) FROM checks ch WHERE ch.customer_id=c.id AND ch.status='completed') checkCount FROM customers c WHERE c.deleted_at IS NULL ORDER BY c.name COLLATE NOCASE",
  );
}

export async function getCustomer(id: string) {
  const db = await getDb();
  return db.getFirstAsync<any>(
    "SELECT c.id,c.name,c.phone,c.notes,c.created_at createdAt,MAX(0,COALESCE((SELECT SUM(ch.grand_total_minor) FROM checks ch WHERE ch.customer_id=c.id AND ch.status='completed'),0)-COALESCE((SELECT SUM(p.amount_minor) FROM payments p JOIN checks ch ON ch.id=p.check_id WHERE ch.customer_id=c.id AND ch.status='completed'),0)) balanceMinor FROM customers c WHERE c.id=? AND c.deleted_at IS NULL",
    id,
  );
}

export async function getCustomerChecks(id: string) {
  const db = await getDb();
  return db.getAllAsync<any>(
    "SELECT ch.id,ch.check_number checkNumber,ch.grand_total_minor grandTotalMinor,ch.payment_status paymentStatus,ch.initial_payment_type paymentType,ch.created_at createdAt,COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.check_id=ch.id),0) paidMinor FROM checks ch WHERE ch.customer_id=? AND ch.status='completed' ORDER BY ch.created_at DESC",
    id,
  );
}

export async function getCustomerPayments(id: string) {
  const db = await getDb();
  return db.getAllAsync<any>(
    'SELECT p.id,p.check_id checkId,ch.check_number checkNumber,p.amount_minor amountMinor,p.payment_method method,p.created_at createdAt FROM payments p JOIN checks ch ON ch.id=p.check_id WHERE ch.customer_id=? AND ch.status=\'completed\' ORDER BY p.created_at DESC',
    id,
  );
}
