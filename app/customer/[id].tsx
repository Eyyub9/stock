import { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Button, Surface, Text } from 'react-native-paper';
import { getCustomer, getCustomerChecks, getCustomerPayments } from '@/services/customerService';
import { formatMoney } from '@/services/money';
import { palette } from '@/constants/theme';

type Customer = { id: string; name: string; phone: string; notes: string; balanceMinor: number };
type CustomerCheck = { id: string; checkNumber: string; grandTotalMinor: number; paymentStatus: string; createdAt: string; paidMinor: number };
type CustomerPayment = { id: string; checkId: string; checkNumber: string; amountMinor: number; method: 'cash' | 'card'; createdAt: string };

export default function CustomerDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [checks, setChecks] = useState<CustomerCheck[]>([]);
  const [payments, setPayments] = useState<CustomerPayment[]>([]);
  const load = useCallback(async () => {
    try {
      const [savedCustomer, savedChecks, savedPayments] = await Promise.all([getCustomer(id), getCustomerChecks(id), getCustomerPayments(id)]);
      setCustomer(savedCustomer); setChecks(savedChecks); setPayments(savedPayments);
    } catch (error) { Alert.alert('Müşteri açılamadı', error instanceof Error ? error.message : 'Hesap bilgileri okunamadı.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const header = customer ? <>
    <Text variant="headlineSmall" style={{ fontWeight: '900' }}>{customer.name}</Text>
    <Text style={{ color: palette.muted, marginTop: 4 }}>{customer.phone || 'Telefon belirtilmedi'}{customer.notes ? ' · ' + customer.notes : ''}</Text>
    <Surface elevation={0} style={{ padding: 17, marginVertical: 16, borderRadius: 15, backgroundColor: customer.balanceMinor > 0 ? palette.redSoft : palette.greenSoft }}>
      <Text style={{ color: palette.muted }}>Kalan müşteri bakiyesi</Text>
      <Text variant="headlineMedium" style={{ fontWeight: '900', color: customer.balanceMinor > 0 ? palette.red : palette.green }}>{formatMoney(customer.balanceMinor)}</Text>
    </Surface>
    <Text variant="titleMedium" style={{ fontWeight: '800', marginBottom: 8 }}>Ödeme geçmişi</Text>
    {payments.length === 0 ? <Text style={{ color: palette.muted, marginBottom: 14 }}>Henüz ödeme kaydı yok.</Text> : payments.map(payment => <Pressable key={payment.id} onPress={() => router.push({ pathname: '/sale/[id]', params: { id: payment.checkId } })}>
      <Surface elevation={0} style={{ padding: 12, marginBottom: 7, borderRadius: 12, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ fontWeight: '700' }}>{payment.method === 'cash' ? 'Nakit' : 'Kart'} · {payment.checkNumber}</Text><Text style={{ fontWeight: '800', color: palette.green }}>{formatMoney(payment.amountMinor)}</Text></View>
        <Text style={{ color: palette.muted, fontSize: 12, marginTop: 3 }}>{new Date(payment.createdAt).toLocaleString('tr-TR')}</Text>
      </Surface>
    </Pressable>)}
    <Text variant="titleMedium" style={{ fontWeight: '800', marginTop: 14, marginBottom: 8 }}>Müşteri çekleri</Text>
  </> : <Text>Müşteri hesabı yükleniyor…</Text>;
  return <>
    <Stack.Screen options={{ title: customer?.name ?? 'Müşteri hesabı' }} />
    <FlatList style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={{ padding: 18, flexGrow: 1 }} data={checks} keyExtractor={check => check.id} ListHeaderComponent={header} ListEmptyComponent={<Text style={{ color: palette.muted, textAlign: 'center', marginTop: 25 }}>Müşteri çeki yok.</Text>} renderItem={({ item }) => <Surface elevation={0} style={{ padding: 14, marginBottom: 9, borderRadius: 14, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1 }}>
      <Pressable onPress={() => router.push({ pathname: '/sale/[id]', params: { id: item.id } })}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ fontWeight: '800' }}>{item.checkNumber}</Text><Text style={{ fontWeight: '800' }}>{formatMoney(item.grandTotalMinor)}</Text></View>
        <Text style={{ color: palette.muted, fontSize: 12, marginTop: 4 }}>{new Date(item.createdAt).toLocaleString('tr-TR')} · {formatMoney(item.paidMinor)} ödendi · {item.paymentStatus}</Text>
      </Pressable>
      {item.paymentStatus !== 'paid' ? <Button compact icon="cash-plus" onPress={() => router.push({ pathname: '/payments/new', params: { checkId: item.id } })}>Ödeme al</Button> : null}
    </Surface>} />
  </>;
}
