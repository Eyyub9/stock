import { useCallback, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Searchbar, SegmentedButtons, Surface, Text } from 'react-native-paper';
import { recentMovements } from '@/services/stockService';
import { palette } from '@/constants/theme';
import type { StockMovement } from '@/types/models';

export default function Activity() {
  const [rows, setRows] = useState<StockMovement[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  useFocusEffect(useCallback(() => {
    void recentMovements(300).then(setRows).catch(error => Alert.alert('Hareketler yüklenemedi', error instanceof Error ? error.message : 'Hareket geçmişi okunamadı.'));
  }, []));
  const visible = rows.filter(row => (filter === 'all' || row.type === filter) && `${row.productName} ${row.warehouseName} ${row.note}`.toLocaleLowerCase('tr').includes(query.toLocaleLowerCase('tr')));
  return <View style={{ flex: 1, backgroundColor: palette.canvas, paddingTop: 58 }}>
    <View style={{ paddingHorizontal: 20 }}>
      <Text variant="headlineMedium" style={{ fontWeight: '800', color: palette.ink }}>Stok hareketleri</Text>
      <Text style={{ color: palette.muted, marginTop: 3 }}>Kaydedilen tüm işlemler</Text>
      <Searchbar placeholder="Hareketlerde ara" value={query} onChangeText={setQuery} style={{ marginTop: 16, borderRadius: 14, backgroundColor: '#fff' }} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 12 }}>
        <SegmentedButtons value={filter} onValueChange={setFilter} buttons={[{ value: 'all', label: 'Tümü' }, { value: 'in', label: 'Giriş' }, { value: 'out', label: 'Çıkış' }, { value: 'sale', label: 'Satış' }, { value: 'adjustment', label: 'Sayım' }]} />
      </ScrollView>
    </View>
    <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 30 }}>
      {visible.map(row => {
        const label = row.type === 'adjustment' ? 'Sayım: ' : row.type === 'in' ? '+' : '−';
        return <Surface key={row.id} elevation={0} style={{ padding: 15, marginBottom: 9, borderRadius: 15, backgroundColor: '#fff', borderWidth: 1, borderColor: palette.line }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ fontWeight: '800', color: palette.ink }}>{row.productName}</Text>
            <Text style={{ fontWeight: '800', color: row.type === 'in' ? palette.green : palette.amber }}>{label}{Math.abs(row.quantity)}</Text>
          </View>
          <Text style={{ color: palette.muted, fontSize: 12, marginTop: 5 }}>{row.warehouseName} · {row.userName}</Text>
          <Text style={{ color: palette.muted, fontSize: 12, marginTop: 3 }}>{new Date(row.createdAt).toLocaleString('tr-TR')}{row.note ? ` · ${row.note}` : ''}</Text>
        </Surface>;
      })}
      {visible.length === 0 ? <Text style={{ textAlign: 'center', color: palette.muted, marginTop: 30 }}>Bu filtrede hareket bulunamadı.</Text> : null}
    </ScrollView>
  </View>;
}
