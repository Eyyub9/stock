import { useCallback, useState } from 'react';
import { Alert, RefreshControl, ScrollView, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { ActivityIndicator, Button, Surface, Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { palette } from '@/constants/theme';
import { dashboardStats, recentMovements } from '@/services/stockService';
import { formatMoney } from '@/services/money';
import type { DashboardStats, StockMovement } from '@/types/models';

export default function Home() {
  const router = useRouter();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [moves, setMoves] = useState<StockMovement[]>([]);
  const [refresh, setRefresh] = useState(false);
  const load = useCallback(async () => {
    setRefresh(true);
    try { const [summary, latest] = await Promise.all([dashboardStats(), recentMovements(5)]); setStats(summary); setMoves(latest); }
    catch (error) { Alert.alert('Özet yüklenemedi', error instanceof Error ? error.message : 'Özet bilgileri okunamadı.'); }
    finally { setRefresh(false); }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const cards = [
    { icon: 'package-variant-closed', label: 'Toplam ürün', value: stats?.productCount ?? '—', color: palette.green },
    { icon: 'layers-outline', label: 'Toplam stok', value: stats?.stockTotal ?? '—', color: palette.ink },
    { icon: 'alert-outline', label: 'Kritik stok', value: stats?.criticalCount ?? '—', color: palette.red },
    { icon: 'cash-multiple', label: 'Bugünkü satış', value: stats ? formatMoney(stats.todaySalesMinor) : '—', color: palette.green },
    { icon: 'account-cash-outline', label: 'Açık müşteri bakiyesi', value: stats ? formatMoney(stats.receivableMinor) : '—', color: palette.amber },
    { icon: 'sync', label: 'Bekleyen aktarım', value: stats?.syncWaiting ?? '—', color: palette.ink },
  ];

  return <ScrollView style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={{ padding: 20, paddingTop: 58, paddingBottom: 28 }} refreshControl={<RefreshControl refreshing={refresh} onRefresh={() => void load()} />}>
    <Text variant="labelLarge" style={{ color: palette.green, letterSpacing: 1.3 }}>HIRDAVAT STOK VE SATIŞ</Text>
    <Text variant="headlineMedium" style={{ fontWeight: '800', color: palette.ink, marginTop: 5 }}>Günaydın 👋</Text>
    <Text style={{ color: palette.muted, marginTop: 4 }}>Stok, satış ve müşteri hesabı özeti</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 24 }}>
      {cards.map(card => <Surface key={card.label} elevation={0} style={{ width: '47%', flexGrow: 1, minHeight: 112, padding: 14, borderRadius: 18, backgroundColor: '#fff', borderWidth: 1, borderColor: palette.line }}>
        <MaterialCommunityIcons name={card.icon as never} color={card.color} size={21} />
        <Text style={{ color: palette.muted, marginTop: 10, fontSize: 12 }}>{card.label}</Text>
        <Text variant="titleMedium" numberOfLines={1} style={{ fontWeight: '800', color: palette.ink, marginTop: 2 }}>{stats ? card.value : <ActivityIndicator size="small" />}</Text>
      </Surface>)}
    </View>
    <Text variant="titleMedium" style={{ fontWeight: '800', marginTop: 26, marginBottom: 12, color: palette.ink }}>Hızlı işlemler</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 9 }}>
      <Button mode="contained" icon="cart-outline" onPress={() => router.push('/(tabs)/sales')} style={{ borderRadius: 12 }}>Satış</Button>
      <Button mode="outlined" icon="barcode-scan" onPress={() => router.push('/scan')} style={{ borderRadius: 12 }}>Barkod okut</Button>
      <Button mode="outlined" icon="plus" onPress={() => router.push('/product/new')} style={{ borderRadius: 12 }}>Ürün ekle</Button>
      <Button mode="outlined" icon="account-group" onPress={() => router.push('/customers')} style={{ borderRadius: 12 }}>Müşteriler</Button>
      <Button mode="outlined" icon="arrow-down-bold" onPress={() => router.push({ pathname: '/movement', params: { type: 'in' } })} style={{ borderRadius: 12 }}>Stok girişi</Button>
    </View>
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 27, marginBottom: 8 }}>
      <Text variant="titleMedium" style={{ fontWeight: '800', color: palette.ink }}>Son hareketler</Text>
      <Text onPress={() => router.push('/activity')} style={{ color: palette.green, fontWeight: '700' }}>Tümünü gör</Text>
    </View>
    {moves.length === 0 ? <Surface elevation={0} style={{ padding: 20, borderRadius: 14, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1 }}><Text style={{ color: palette.muted }}>Henüz stok hareketi yok.</Text></Surface> : moves.map(movement => {
      const sale = movement.type === 'sale';
      const incoming = movement.type === 'in';
      return <Surface key={movement.id} elevation={0} style={{ padding: 14, marginTop: 8, borderRadius: 14, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: incoming ? palette.greenSoft : palette.amberSoft }}>
            <MaterialCommunityIcons name={movement.type === 'adjustment' ? 'clipboard-check-outline' : incoming ? 'arrow-down' : sale ? 'cart-outline' : 'arrow-up'} size={19} color={incoming ? palette.green : palette.amber} />
          </View>
          <View style={{ flex: 1 }}><Text style={{ fontWeight: '700', color: palette.ink }}>{movement.productName}</Text><Text style={{ color: palette.muted, fontSize: 12 }}>{movement.warehouseName} · {new Date(movement.createdAt).toLocaleString('tr-TR')}</Text></View>
          <Text style={{ fontWeight: '800', color: palette.ink }}>{movement.type === 'adjustment' ? 'Sayım: ' : incoming ? '+' : '−'}{Math.abs(movement.quantity)}</Text>
        </View>
      </Surface>;
    })}
  </ScrollView>;
}
