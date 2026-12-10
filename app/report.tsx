import { useCallback, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { Stack, useFocusEffect } from 'expo-router';
import { Button, Surface, Text, TextInput } from 'react-native-paper';
import { loadStockReport, type StockReportMovement } from '@/services/reportService';
import { useAppStore } from '@/store/appStore';
import { can } from '@/services/permissions';
import { palette } from '@/constants/theme';
import type { Warehouse } from '@/repositories/warehouseRepository';

export default function Report() {
  const role = useAppStore((state) => state.role);
  const [from, setFrom] = useState(new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  const [rows, setRows] = useState<StockReportMovement[]>([]);
  const [summary, setSummary] = useState({ products: 0, stock: 0, critical: 0 });
  const [warehouseId, setWarehouseId] = useState('');
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!can(role, 'report.read')) return;
    setLoading(true);
    try {
      const report = await loadStockReport({ from, to, warehouseId });
      setWarehouses(report.warehouses);
      setSummary(report.summary);
      setRows(report.movements);
      if (!warehouseId && report.warehouses[0]) setWarehouseId(report.warehouses[0].id);
    } catch (error) {
      Alert.alert(
        'Rapor yüklenemedi',
        error instanceof Error ? error.message : 'Stok raporu okunamadı.',
      );
    } finally {
      setLoading(false);
    }
  }, [from, to, warehouseId, role]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  if (!can(role, 'report.read')) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.canvas }}>
        <Text>Bu raporu görüntüleme yetkiniz yok.</Text>
      </View>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Stok raporu' }} />
      <ScrollView
        style={{ flex: 1, backgroundColor: palette.canvas }}
        contentContainerStyle={{ padding: 20 }}
      >
        <Text variant="titleLarge" style={{ fontWeight: '800', color: palette.ink, marginBottom: 14 }}>
          Stok raporu
        </Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <TextInput
            label="Başlangıç (YYYY-AA-GG)"
            value={from}
            onChangeText={setFrom}
            mode="outlined"
            style={{ flex: 1, backgroundColor: '#fff' }}
          />
          <TextInput
            label="Bitiş (YYYY-AA-GG)"
            value={to}
            onChangeText={setTo}
            mode="outlined"
            style={{ flex: 1, backgroundColor: '#fff' }}
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 10, marginBottom: 14 }}>
          {warehouses.map((warehouse) => (
            <Button
              key={warehouse.id}
              compact
              mode={warehouseId === warehouse.id ? 'contained' : 'outlined'}
              onPress={() => setWarehouseId(warehouseId === warehouse.id ? '' : warehouse.id)}
              style={{ marginRight: 7 }}
            >
              {warehouse.name}
            </Button>
          ))}
        </ScrollView>

        <View style={{ flexDirection: 'row', gap: 9 }}>
          {[
            ['Ürün', summary.products],
            ['Toplam stok', summary.stock],
            ['Kritik ürün', summary.critical],
          ].map(([label, value]) => (
            <Surface
              key={String(label)}
              elevation={0}
              style={{
                flex: 1,
                padding: 13,
                borderRadius: 14,
                backgroundColor: '#fff',
                borderColor: palette.line,
                borderWidth: 1,
              }}
            >
              <Text style={{ fontSize: 11, color: palette.muted }}>{label}</Text>
              <Text variant="titleLarge" style={{ fontWeight: '800', marginTop: 5 }}>
                {value}
              </Text>
            </Surface>
          ))}
        </View>

        <Button
          icon="filter"
          mode="contained"
          loading={loading}
          disabled={loading}
          onPress={() => void load()}
          style={{ marginTop: 14 }}
        >
          Raporu güncelle
        </Button>
        <Text variant="titleMedium" style={{ fontWeight: '800', marginTop: 22, marginBottom: 8 }}>
          Seçili dönemde {rows.length} hareket{rows.length === 1000 ? ' (en fazla 1000)' : ''}
        </Text>
        {rows.map((row) => (
          <Surface
            key={row.id}
            elevation={0}
            style={{
              padding: 14,
              marginBottom: 8,
              borderRadius: 14,
              backgroundColor: '#fff',
              borderColor: palette.line,
              borderWidth: 1,
            }}
          >
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontWeight: '800', color: palette.ink, flex: 1 }}>
                {row.product_name}
              </Text>
              <Text style={{ fontWeight: '800', color: row.type === 'in' ? palette.green : palette.amber }}>
                {row.type === 'adjustment' ? 'Sayım: ' : row.type === 'in' ? '+' : '−'}{row.quantity}
              </Text>
            </View>
            <Text style={{ fontSize: 12, color: palette.muted, marginTop: 4 }}>
              {row.warehouse_name} · {row.user_name}
            </Text>
            <Text style={{ fontSize: 12, color: palette.muted, marginTop: 3 }}>
              {new Date(row.created_at).toLocaleString('tr-TR')}{row.note ? ' · ' + row.note : ''}
            </Text>
          </Surface>
        ))}
        {rows.length === 0 ? (
          <Text style={{ color: palette.muted, textAlign: 'center', marginTop: 28 }}>
            Bu tarih aralığında hareket yok.
          </Text>
        ) : null}
      </ScrollView>
    </>
  );
}

