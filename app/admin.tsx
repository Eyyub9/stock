import { useCallback, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { Button, Menu, Surface, Text, TextInput } from 'react-native-paper';
import { createManagedUser, deleteManagedUser, listManagedUsers, setManagedUserActive, type ManagedUser } from '@/services/adminService';
import { useAppStore } from '@/store/appStore';
import { palette } from '@/constants/theme';

export default function AdminUsers() {
  const router = useRouter();
  const role = useAppStore((s) => s.role);
  const currentUserId = useAppStore((s) => s.backendUserId);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [newRole, setNewRole] = useState<'staff' | 'manager'>('staff');
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setUsers(await listManagedUsers()); }
    catch (error) { Alert.alert('Kullanıcılar yüklenemedi', error instanceof Error ? error.message : 'İstek başarısız oldu.'); }
  }, []);
  useFocusEffect(useCallback(() => { if (role === 'admin') void load(); }, [role, load]));

  if (role !== 'admin') {
    return <><Stack.Screen options={{ title: 'Kullanıcı yönetimi' }} /><View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: palette.canvas }}><Text style={{ textAlign: 'center' }}>Bu ekran yalnızca admin hesabına açıktır.</Text><Button onPress={() => router.back()}>Geri dön</Button></View></>;
  }

  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (username.trim().length < 3 || password.length < 12) throw new Error('Kullanıcı adı en az 3, parola en az 12 karakter olmalıdır.');
      await createManagedUser(username.trim(), password, newRole);
      setUsername(''); setPassword('');
      await load();
      Alert.alert('Kullanıcı oluşturuldu', 'Yeni hesap kullanıma hazır.');
    } catch (error) { Alert.alert('Kullanıcı oluşturulamadı', error instanceof Error ? error.message : 'İstek başarısız oldu.'); }
    finally { setBusy(false); }
  };

  const toggleActive = (user: ManagedUser) => Alert.alert(user.active ? 'Hesabı askıya al' : 'Hesabı etkinleştir', `${user.username} hesabının durumunu değiştirmek istiyor musunuz?`, [
    { text: 'Vazgeç', style: 'cancel' },
    { text: user.active ? 'Askıya al' : 'Etkinleştir', onPress: async () => { try { await setManagedUserActive(user.id, !user.active); await load(); } catch (error) { Alert.alert('İşlem başarısız', error instanceof Error ? error.message : 'İstek başarısız oldu.'); } } },
  ]);

  const remove = (user: ManagedUser) => Alert.alert('Kullanıcıyı kalıcı sil', `${user.username} hesabı ve yalnızca bu hesaba ait veriler silinecek. Bu işlem geri alınamaz.`, [
    { text: 'Vazgeç', style: 'cancel' },
    { text: 'Sil', style: 'destructive', onPress: async () => { try { await deleteManagedUser(user.id); await load(); } catch (error) { Alert.alert('Silme başarısız', error instanceof Error ? error.message : 'İstek başarısız oldu.'); } } },
  ]);

  return <><Stack.Screen options={{ title: 'Kullanıcı yönetimi' }} /><ScrollView style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={{ padding: 18, paddingBottom: 36 }}>
    <Text variant="headlineSmall" style={{ fontWeight: '900', color: palette.ink }}>Hesaplar</Text>
    <Text style={{ color: palette.muted, marginTop: 4, marginBottom: 14 }}>Kullanıcıların erişimini yönetin. İşlemler denetim kaydına eklenir.</Text>
    <Surface elevation={0} style={{ padding: 15, borderRadius: 14, backgroundColor: '#fff', borderWidth: 1, borderColor: palette.line }}>
      <Text variant="titleMedium" style={{ fontWeight: '800', marginBottom: 10 }}>Yeni kullanıcı</Text>
      <TextInput label="Kullanıcı adı" value={username} onChangeText={setUsername} autoCapitalize="none" mode="outlined" style={{ marginBottom: 9, backgroundColor: '#fff' }} />
      <TextInput label="Parola (en az 12 karakter)" value={password} onChangeText={setPassword} secureTextEntry mode="outlined" style={{ marginBottom: 9, backgroundColor: '#fff' }} />
      <Menu visible={menuOpen} onDismiss={() => setMenuOpen(false)} anchor={<Button mode="outlined" onPress={() => setMenuOpen(true)}>Rol: {newRole === 'manager' ? 'Depo sorumlusu' : 'Personel'}</Button>}>
        <Menu.Item title="Personel" onPress={() => { setNewRole('staff'); setMenuOpen(false); }} />
        <Menu.Item title="Depo sorumlusu" onPress={() => { setNewRole('manager'); setMenuOpen(false); }} />
      </Menu>
      <Button mode="contained" loading={busy} disabled={busy} onPress={() => void create()} style={{ marginTop: 10 }}>Hesap oluştur</Button>
    </Surface>
    <Text variant="titleMedium" style={{ fontWeight: '800', marginTop: 22, marginBottom: 9 }}>Kullanıcı listesi · {users.length}</Text>
    {users.map((user) => <Surface key={user.id} elevation={0} style={{ padding: 14, borderRadius: 13, backgroundColor: '#fff', borderWidth: 1, borderColor: palette.line, marginBottom: 9 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}><Text style={{ fontWeight: '800', color: palette.ink }}>{user.username}{user.id === currentUserId ? ' · siz' : ''}</Text><Text style={{ color: user.active ? palette.green : palette.red, fontWeight: '700' }}>{user.active ? 'Aktif' : 'Askıda'}</Text></View>
      <Text style={{ color: palette.muted, marginTop: 3 }}>{user.role === 'admin' ? 'Admin' : user.role === 'manager' ? 'Depo sorumlusu' : 'Personel'}</Text>
      <View style={{ flexDirection: 'row', gap: 7, marginTop: 9 }}><Button compact mode="outlined" disabled={user.id === currentUserId} onPress={() => toggleActive(user)}>{user.active ? 'Askıya al' : 'Etkinleştir'}</Button><Button compact textColor={palette.red} disabled={user.id === currentUserId} onPress={() => remove(user)}>Sil</Button></View>
    </Surface>)}
    {!users.length ? <Text style={{ color: palette.muted }}>Kullanıcı bulunamadı.</Text> : null}
  </ScrollView></>;
}
