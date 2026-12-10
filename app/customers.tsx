import { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { Button, Surface, Text, TextInput } from 'react-native-paper';
import { createCustomer, listCustomers } from '@/services/customerService';
import { formatMoney } from '@/services/money';
import { palette } from '@/constants/theme';

export default function Customers() {
  const router = useRouter();
  const [rows, setRows] = useState<any[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setRows(await listCustomers()); }
    catch (error) { Alert.alert('Müşteriler açılamadı', error instanceof Error ? error.message : 'Müşteri listesi okunamadı.'); }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try { await createCustomer({ name, phone, notes }); setName(''); setPhone(''); setNotes(''); await load(); }
    catch (error) { Alert.alert('Müşteri eklenemedi', error instanceof Error ? error.message : 'Müşteri kaydedilemedi.'); }
    finally { setBusy(false); }
  };
  const header = <>
    <Text variant="titleLarge" style={{ fontWeight: '900', marginBottom: 14 }}>Müşteri cari hesabı</Text>
    <Text variant="titleMedium" style={{ fontWeight: '800', marginTop: 8, marginBottom: 10 }}>Yeni müşteri</Text>
    <TextInput label="Ad soyad / firma" value={name} onChangeText={setName} mode="outlined" style={{ marginBottom: 8, backgroundColor: '#fff' }} />
    <TextInput label="Telefon" value={phone} onChangeText={setPhone} keyboardType="phone-pad" mode="outlined" style={{ marginBottom: 8, backgroundColor: '#fff' }} />
    <TextInput label="Not" value={notes} onChangeText={setNotes} mode="outlined" style={{ marginBottom: 10, backgroundColor: '#fff' }} />
    <Button mode="contained" loading={busy} disabled={busy || !name.trim()} onPress={() => void save()} style={{ borderRadius: 12, marginBottom: 18 }}>Müşteri kaydet</Button>
    <Text variant="titleMedium" style={{ fontWeight: '800', marginBottom: 8 }}>Kayıtlı müşteriler</Text>
  </>;
  return <>
    <Stack.Screen options={{ title: 'Müşteriler' }} />
    <FlatList style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={{ padding: 18, paddingBottom: 35, flexGrow: 1 }} data={rows} keyExtractor={row => row.id} ListHeaderComponent={header} ListEmptyComponent={<Text style={{ textAlign: 'center', color: palette.muted, marginTop: 18 }}>Henüz müşteri yok.</Text>} renderItem={({ item }) => <Pressable onPress={() => router.push({ pathname: '/customer/[id]', params: { id: item.id } })}>
      <Surface elevation={0} style={{ padding: 14, marginBottom: 8, borderRadius: 14, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ fontWeight: '800' }}>{item.name}</Text><Text style={{ fontWeight: '800', color: item.balanceMinor > 0 ? palette.red : palette.green }}>{formatMoney(item.balanceMinor)}</Text></View>
        <Text style={{ color: palette.muted, fontSize: 12, marginTop: 4 }}>{item.phone || 'Telefon belirtilmedi'} · {item.checkCount} çek</Text>
      </Surface>
    </Pressable>} />
  </>;
}
