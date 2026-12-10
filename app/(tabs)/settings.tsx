import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Divider, Surface, Switch, Text } from 'react-native-paper';
import { useAppStore } from '@/store/appStore';
import { palette } from '@/constants/theme';

export default function Settings() {
  const router = useRouter();
  const role = useAppStore((state) => state.role);
  const userName = useAppStore((state) => state.userName);
  const backendUserId = useAppStore((state) => state.backendUserId);
  const dark = useAppStore((state) => state.dark);
  const toggle = useAppStore((state) => state.toggleTheme);
  const roleName = role === 'admin' ? 'Admin' : role === 'manager' ? 'Depo Sorumlusu' : 'Personel';

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: palette.canvas }}
      contentContainerStyle={{ padding: 20, paddingTop: 58 }}
    >
      <Text variant="headlineMedium" style={{ fontWeight: '800', color: palette.ink }}>
        Ayarlar
      </Text>
      <Text style={{ color: palette.muted, marginTop: 3, marginBottom: 18 }}>
        Depo ve uygulama tercihleri
      </Text>

      <Surface elevation={0} style={{ padding: 16, borderRadius: 16, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1 }}>
        <Text variant="titleMedium" style={{ fontWeight: '800' }}>Aktif kullanıcı</Text>
        <Text style={{ color: palette.muted, marginTop: 4 }}>{userName} · {roleName}</Text>
        {backendUserId ? <Text style={{ color: palette.muted, fontSize: 11, marginTop: 3 }}>Sunucu hesabına ait yerel veriler</Text> : <Text style={{ color: palette.muted, fontSize: 11, marginTop: 3 }}>Sunucu hesabı bağlandığında yerel veriler hesap bazında ayrılır.</Text>}
        <Divider style={{ marginVertical: 14 }} />
        <Text style={{ color: palette.muted, fontSize: 12 }}>Rol, doğrulanmış sunucu hesabından alınır.</Text>
        {role === 'admin' ? <Button mode="outlined" icon="account-cog-outline" onPress={() => router.push('/admin')} style={{ marginTop: 12, borderRadius: 12 }}>Kullanıcı yönetimi</Button> : null}
      </Surface>

      <Surface elevation={0} style={{ padding: 16, borderRadius: 16, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1, marginTop: 12 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View>
            <Text style={{ fontWeight: '800' }}>Koyu tema</Text>
            <Text style={{ color: palette.muted, fontSize: 12 }}>Ekran görünümünü değiştir</Text>
          </View>
          <Switch value={dark} onValueChange={toggle} />
        </View>
      </Surface>

      <Surface elevation={0} style={{ padding: 16, borderRadius: 16, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1, marginTop: 12 }}>
        <Text variant="titleMedium" style={{ fontWeight: '800' }}>Depo ve katalog</Text>
        <Text style={{ color: palette.muted, marginTop: 4 }}>Depo ve ürün kategorilerini yönetin</Text>
        <Button mode="outlined" icon="warehouse" onPress={() => router.push('/warehouse')} style={{ marginTop: 12, borderRadius: 12 }}>
          Depo yönetimi
        </Button>
        <Button mode="outlined" icon="shape-outline" onPress={() => router.push('/categories')} style={{ marginTop: 8, borderRadius: 12 }}>
          Kategori yönetimi
        </Button>
        <Button mode="outlined" icon="chart-box-outline" onPress={() => router.push('/report')} style={{ marginTop: 8, borderRadius: 12 }}>
          Stok raporu
        </Button>
      </Surface>

      <Surface elevation={0} style={{ padding: 16, borderRadius: 16, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1, marginTop: 12 }}>
        <Text variant="titleMedium" style={{ fontWeight: '800' }}>Çevrimdışı ve senkronizasyon</Text>
        <Text style={{ color: palette.muted, marginTop: 6, lineHeight: 20 }}>Çevrimdışı satış ve stok hareketleri yerelde saklanır; backend adresi ve hesabı senkronizasyon ekranından ayarlanır.</Text>
        <Button mode="contained" icon="sync" onPress={() => router.push('/sync')} style={{ marginTop: 12, borderRadius: 12 }}>Senkronizasyon ayarları</Button>
        <Button mode="outlined" icon="account-group" onPress={() => router.push('/customers')} style={{ marginTop: 8, borderRadius: 12 }}>Müşteriler ve veresiye</Button>
        <Button mode="outlined" icon="receipt-text-outline" onPress={() => router.push('/checks')} style={{ marginTop: 8, borderRadius: 12 }}>Satış çekleri</Button>
      </Surface>
    </ScrollView>
  );
}
