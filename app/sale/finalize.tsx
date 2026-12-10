import { useCallback, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Button, Menu, SegmentedButtons, Surface, Text, TextInput } from 'react-native-paper';
import { completeCheck, getCheckDetails, type Check } from '@/services/saleService';
import { listCustomers } from '@/services/customerService';
import { formatMoney } from '@/services/money';
import { uid } from '@/database/db';
import { palette } from '@/constants/theme';
import { useAppStore } from '@/store/appStore';
import { parseMoneyToMinor } from '@/services/decimalInput';

type PaymentType = 'cash' | 'card' | 'credit' | 'mixed';
type Customer = { id: string; name: string; phone: string; balanceMinor: number };
const draftMinor = (value: string): number | null => { try { return parseMoneyToMinor(value, true, true); } catch { return null; } };

export default function Finalize() {
  const { checkId } = useLocalSearchParams<{ checkId: string }>();
  const router = useRouter();
  const userName = useAppStore(state => state.userName);
  const [check, setCheck] = useState<Check | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [type, setType] = useState<PaymentType>('cash');
  const [cash, setCash] = useState('');
  const [card, setCard] = useState('');
  const [menu, setMenu] = useState(false);
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(uid);

  useFocusEffect(useCallback(() => {
    let mounted = true;
    void Promise.all([getCheckDetails(checkId), listCustomers()]).then(([savedCheck, savedCustomers]) => {
      if (!mounted) return;
      setCheck(savedCheck);
      setCustomers(savedCustomers);
      if (savedCheck) {
        setCash((savedCheck.grandTotalMinor / 100).toFixed(2).replace('.', ','));
        setCard('0');
      }
    }).catch(error => Alert.alert('Çek açılamadı', error instanceof Error ? error.message : 'Çek bilgisi okunamadı.'));
    return () => { mounted = false; };
  }, [checkId]));

  const total = check?.grandTotalMinor ?? 0;
  const changeType = (value: string) => {
    const next = value as PaymentType;
    setType(next);
    if (next === 'cash') { setCash((total / 100).toFixed(2).replace('.', ',')); setCard('0'); }
    else if (next === 'card') { setCash('0'); setCard((total / 100).toFixed(2).replace('.', ',')); }
    else { setCash('0'); setCard('0'); }
  };
  const cashDraftMinor = draftMinor(cash);
  const cardDraftMinor = draftMinor(card);
  const paid = type === 'cash' || type === 'card' ? total : (cashDraftMinor ?? 0) + (cardDraftMinor ?? 0);
  const amountsValid = type !== 'mixed' && type !== 'credit' || cashDraftMinor !== null && cardDraftMinor !== null;
  const needsCustomer = type === 'credit' || (type === 'mixed' ? false : paid < total);
  const mixedAmountsMatch = type !== 'mixed' || paid === total;
  const complete = async () => {
    if (!check || saving) return;
    setSaving(true);
    try {
      await completeCheck({
        checkId: check.id,
        paymentType: type,
        customerId: customerId || null,
        cashAmountMinor: type === 'cash' ? total : type === 'mixed' || type === 'credit' ? parseMoneyToMinor(cash, true, true) : 0,
        cardAmountMinor: type === 'card' ? total : type === 'mixed' || type === 'credit' ? parseMoneyToMinor(card, true, true) : 0,
        idempotencyKey: requestKey,
        userName,
      });
      router.replace({ pathname: '/sale/[id]', params: { id: check.id } });
    } catch (error) {
      Alert.alert('Satış tamamlanamadı', error instanceof Error ? error.message : 'Satış kaydı yapılamadı.');
    } finally { setSaving(false); }
  };

  return <>
    <Stack.Screen options={{ title: 'Satışı tamamla' }} />
    <ScrollView style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={{ padding: 18, paddingBottom: 32 }}>
      {!check ? <Text>Çek yükleniyor…</Text> : <>
        <Text variant="titleLarge" style={{ fontWeight: '900', marginBottom: 4 }}>{check.checkNumber}</Text>
        <Text style={{ color: palette.muted, marginBottom: 14 }}>{check.items.length} kalem · Toplam {formatMoney(total)}</Text>
        {check.items.map(item => <Surface key={item.id} elevation={0} style={{ padding: 12, backgroundColor: '#fff', marginBottom: 7, borderRadius: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ flex: 1, fontWeight: '700' }}>{item.productName} × {item.quantity} {item.unit}</Text>
            <Text style={{ fontWeight: '800' }}>{formatMoney(item.lineTotalMinor)}</Text>
          </View>
          <Text style={{ color: palette.muted, fontSize: 12, marginTop: 3 }}>{formatMoney(item.unitPriceMinor)} / {item.unit}</Text>
        </Surface>)}
        <Text variant="titleMedium" style={{ fontWeight: '800', marginTop: 14, marginBottom: 9 }}>Ödeme türü</Text>
        <SegmentedButtons value={type} onValueChange={changeType} buttons={[{ value: 'cash', label: 'Nakit' }, { value: 'card', label: 'Kart' }, { value: 'credit', label: 'Veresiye' }, { value: 'mixed', label: 'Böl' }]} />
        {type === 'credit' || type === 'mixed' ? <>
          <Menu visible={menu} onDismiss={() => setMenu(false)} anchor={<Button mode="outlined" onPress={() => setMenu(true)} icon="account">{customers.find(customer => customer.id === customerId)?.name ?? 'Müşteri seçin'}</Button>}>
            {customers.map(customer => <Menu.Item key={customer.id} title={customer.name + (customer.phone ? ' · ' + customer.phone : '')} onPress={() => { setCustomerId(customer.id); setMenu(false); }} />)}
          </Menu>
          {customers.length === 0 ? <Button onPress={() => router.push('/customers')}>Müşteri oluştur</Button> : null}
          <TextInput label="Nakit alınan (AZN)" value={cash} onChangeText={setCash} keyboardType="decimal-pad" mode="outlined" style={{ marginTop: 12, backgroundColor: '#fff' }} />
          <TextInput label="Kart alınan (AZN)" value={card} onChangeText={setCard} keyboardType="decimal-pad" mode="outlined" style={{ marginTop: 10, backgroundColor: '#fff' }} />
          <Text style={{ color: palette.muted, marginTop: 8 }}>{type === 'credit' ? 'Ödenmeyen tutar müşterinin açık bakiyesi olarak kalır.' : 'Nakit ve kart tutarlarının toplamı çek toplamına eşit olmalıdır.'}</Text>
        </> : null}
        <Surface elevation={0} style={{ padding: 15, marginTop: 18, borderRadius: 14, backgroundColor: palette.greenSoft }}>
          <Text style={{ fontWeight: '800', color: palette.green }}>Genel toplam: {formatMoney(total)}</Text>
          {needsCustomer && !customerId ? <Text style={{ marginTop: 4, color: palette.red }}>Veresiye bakiyesi için müşteri seçin.</Text> : null}
        </Surface>
          <Button mode="contained" loading={saving} disabled={saving || !check.items.length || (needsCustomer && !customerId) || paid > total || !mixedAmountsMatch || !amountsValid} onPress={() => void complete()} style={{ marginTop: 16, borderRadius: 12 }}>Satışı kaydet</Button>
      </>}
    </ScrollView>
  </>;
}
