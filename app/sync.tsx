import { useCallback, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Button, Surface, Text, TextInput } from 'react-native-paper';
import { getApiUrl, getSyncIssues, getSyncSummary, hasSyncToken, loginToBackend, logoutFromBackend, retrySyncItem, saveApiUrl, syncPending, type SyncSummary } from '@/services/syncService';
import { palette } from '@/constants/theme';

type Issue = Awaited<ReturnType<typeof getSyncIssues>>[number];
export default function SyncScreen() {
  const router = useRouter();
  const [apiUrl, setApiUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [summary, setSummary] = useState<SyncSummary | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [url, auth, counts, errors] = await Promise.all([getApiUrl(), hasSyncToken(), getSyncSummary(), getSyncIssues()]);
    setApiUrl(url); setAuthenticated(auth); setSummary(counts); setIssues(errors);
  }, []);
  useFocusEffect(useCallback(() => { void load().catch(e => Alert.alert('Durum okunamadı', e.message)); }, [load]));

  const saveAddress = async () => {
    try { setApiUrl(await saveApiUrl(apiUrl)); Alert.alert('Adres kaydedildi', 'Sunucu adresi bu cihazda saklandı.'); }
    catch (error) { Alert.alert('Adres geçersiz', error instanceof Error ? error.message : 'HTTP veya HTTPS adresi girin.'); }
  };
  const login = async () => {
    setBusy(true);
    try { await saveApiUrl(apiUrl); await loginToBackend(username, password); setPassword(''); setAuthenticated(true); Alert.alert('Bağlantı kuruldu', 'Sunucu oturumu güvenli cihaz deposunda saklandı.'); await load(); void syncPending().catch(() => undefined); }
    catch (error) { Alert.alert('Giriş başarısız', error instanceof Error ? error.message : 'Sunucuya giriş yapılamadı.'); }
    finally { setBusy(false); }
  };
  const sync = async () => {
    setBusy(true);
    try { const result = await syncPending(); await load(); Alert.alert('Senkronizasyon bitti', `${result.sent} kayıt sunucuya gönderildi.${result.conflicts ? ` ${result.conflicts} stok çakışması incelenmeli.` : ''}`); }
    catch (error) { Alert.alert('Senkronizasyon yapılamadı', error instanceof Error ? error.message : 'Ağ bağlantısı kurulamadı.'); }
    finally { setBusy(false); }
  };

  return <ScrollView style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={{ padding: 18, paddingBottom: 32 }}>
    <Text variant="headlineSmall" style={{ fontWeight: '900', marginBottom: 4 }}>Senkronizasyon</Text>
    <Text style={{ color: palette.muted, marginBottom: 14 }}>Yerel kayıtlar SQLite kuyruğunda korunur. Bağlantı kurulunca sırayla sunucuya aktarılır.</Text>
    <Surface elevation={0} style={{ padding: 16, borderRadius: 14, backgroundColor: '#fff', borderWidth: 1, borderColor: palette.line }}>
      <Text variant="titleMedium" style={{ fontWeight: '800' }}>Backend bağlantısı</Text>
      <TextInput label="API adresi" value={apiUrl} onChangeText={setApiUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" mode="outlined" placeholder="http://192.168.1.10:8000" style={{ marginTop: 12, backgroundColor: '#fff' }} />
      <Text style={{ color: palette.muted, fontSize: 12, marginTop: 5 }}>Android emülatöründe varsayılan adres 10.0.2.2'dir. Gerçek telefonda bilgisayarın yerel IP adresini kullanın.</Text>
      <Button mode="outlined" onPress={() => void saveAddress()} style={{ marginTop: 10 }}>Adresi kaydet</Button>
      {authenticated ? <View style={{ marginTop: 10 }}><Text style={{ color: palette.green, fontWeight: '700' }}>Sunucu oturumu açık</Text><Button onPress={() => void logoutFromBackend().then(load)}>Oturumu kapat</Button></View> : <>
        <TextInput label="Kullanıcı adı" value={username} onChangeText={setUsername} autoCapitalize="none" mode="outlined" style={{ marginTop: 12, backgroundColor: '#fff' }} />
        <TextInput label="Parola" value={password} onChangeText={setPassword} secureTextEntry mode="outlined" style={{ marginTop: 10, backgroundColor: '#fff' }} />
        <Button mode="contained" loading={busy} disabled={busy || !username.trim() || !password} onPress={() => void login()} style={{ marginTop: 12 }}>Sunucuya giriş yap</Button>
      </>}
    </Surface>
    <Surface elevation={0} style={{ padding: 16, borderRadius: 14, backgroundColor: '#fff', borderWidth: 1, borderColor: palette.line, marginTop: 12 }}>
      <Text variant="titleMedium" style={{ fontWeight: '800' }}>Kuyruk</Text>
      <Text style={{ color: palette.muted, marginTop: 6 }}>Bekliyor {summary?.queued ?? '—'} · Gönderiliyor {summary?.processing ?? '—'} · Başarısız {summary?.failed ?? '—'} · Çakışma {summary?.conflict ?? '—'} · Tamamlandı {summary?.synced ?? '—'}</Text>
      <Text style={{ color: palette.muted, fontSize: 12, marginTop: 5 }}>Son aktarım: {summary?.lastSyncAt ? new Date(summary.lastSyncAt).toLocaleString('tr-TR') : 'Henüz yok'}</Text>
      <Button mode="contained" icon="sync" loading={busy} disabled={busy || !authenticated} onPress={() => void sync()} style={{ marginTop: 12 }}>Şimdi senkronize et</Button>
      {!authenticated ? <Text style={{ color: palette.amber, fontSize: 12, marginTop: 8 }}>Senkronizasyon için backend hesabıyla giriş yapın.</Text> : null}
    </Surface>
    {issues.map(item => <Surface key={item.id} elevation={0} style={{ padding: 13, borderRadius: 12, backgroundColor: item.status === 'conflict' ? '#FFF0E8' : '#fff', borderWidth: 1, borderColor: palette.line, marginTop: 9 }}>
      <Text style={{ fontWeight: '800', color: item.status === 'conflict' ? palette.red : palette.ink }}>{item.status === 'conflict' ? 'Sunucu çakışması' : 'Aktarım hatası'} · {item.entity_type}</Text>
      <Text style={{ color: palette.muted, fontSize: 12, marginTop: 3 }}>Deneme {item.attempts} · {item.last_error ?? 'Sunucu hatası'}</Text>
      <Button compact onPress={() => void retrySyncItem(item.id).then(sync).catch(error => Alert.alert('Kayıt yeniden kuyruğa alınamadı', error.message))} style={{ alignSelf: 'flex-start', marginTop: 3 }}>Düzelttim, yeniden dene</Button>
    </Surface>)}
    <Button mode="text" onPress={() => router.back()} style={{ marginTop: 8 }}>Geri</Button>
  </ScrollView>;
}
