import { useEffect, useRef, useState } from 'react';
import { Alert, ScrollView } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Button, Menu, SegmentedButtons, Surface, Text, TextInput } from 'react-native-paper';
import { productRepository } from '@/repositories/productRepository';
import { warehouseRepository, type Warehouse } from '@/repositories/warehouseRepository';
import { recordMovement, recordWarehouseTransfer, stockAtWarehouse } from '@/services/stockService';
import { parseDecimalInput } from '@/services/decimalInput';
import { useAppStore } from '@/store/appStore';
import { palette } from '@/constants/theme';
import type { Product } from '@/types/models';

type MovementType = 'in' | 'out' | 'adjustment' | 'transfer';

export default function Movement() {
  const params = useLocalSearchParams<{ productId?: string; type?: string }>();
  const router = useRouter();
  const role = useAppStore((state) => state.role);
  const userName = useAppStore((state) => state.userName);
  const [products, setProducts] = useState<Product[]>([]);
  const [productId, setProductId] = useState(params.productId ?? '');
  const [warehouseId, setWarehouseId] = useState('');
  const [destinationWarehouseId, setDestinationWarehouseId] = useState('');
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [type, setType] = useState<MovementType>(
    params.type === 'out' || params.type === 'adjustment' || params.type === 'transfer' ? params.type : 'in',
  );
  const [whichMenu, setWhichMenu] = useState<'product' | 'warehouse' | 'destination' | null>(null);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [currentStock, setCurrentStock] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [loadedProducts, loadedWarehouses] = await Promise.all([
          productRepository.list(),
          warehouseRepository.listActive(),
        ]);
        if (cancelled) return;
        setProducts(loadedProducts);
        setWarehouses(loadedWarehouses);
        if (loadedWarehouses[0]) setWarehouseId(loadedWarehouses[0].id);
        if (loadedWarehouses[1]) setDestinationWarehouseId(loadedWarehouses[1].id);
      } catch (error) {
        Alert.alert(
          'İşlem formu yüklenemedi',
          error instanceof Error ? error.message : 'Ürün veya depo bilgileri okunamadı.',
        );
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if ((type !== 'adjustment' && type !== 'transfer') || !productId || !warehouseId) {
      setCurrentStock(null);
      return;
    }

    let cancelled = false;
    void stockAtWarehouse(productId, warehouseId)
      .then((stock) => {
        if (!cancelled) setCurrentStock(stock);
      })
      .catch((error) => {
        if (!cancelled) {
          Alert.alert(
            'Stok okunamadı',
            error instanceof Error ? error.message : 'Mevcut miktar okunamadı.',
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [productId, warehouseId, type]);

  const save = async () => {
    if (saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    try {
      const amount = parseDecimalInput(quantity, { decimals: 3, allowZero: type === 'adjustment' });
      if (type === 'transfer') {
        await recordWarehouseTransfer({ productId, sourceWarehouseId: warehouseId, destinationWarehouseId, quantity: amount, note, role, userName });
      } else {
        await recordMovement({ productId, warehouseId, type, quantity: amount, note, role, userName });
      }
      Alert.alert(
        type === 'adjustment' ? 'Sayım kaydedildi' : type === 'transfer' ? 'Transfer kaydedildi' : 'İşlem kaydedildi',
        type === 'adjustment'
          ? 'Sayım sonucu stoğa uygulandı ve hareket geçmişine eklendi.'
          : type === 'transfer' ? 'Kaynak ve hedef depo stokları aynı işlemde güncellendi; hareket sunucuya eşitlenmek üzere sıraya alındı.' : 'Stok ve hareket geçmişi güncellendi.',
      );
      router.back();
    } catch (error) {
      Alert.alert(
        'İşlem yapılamadı',
        error instanceof Error ? error.message : 'Beklenmeyen bir hata oluştu.',
      );
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  const title = type === 'adjustment'
    ? 'Stok sayımı'
    : type === 'transfer'
      ? 'Depolar arası transfer'
    : type === 'in'
      ? 'Stok girişi'
      : 'Stok çıkışı';

  return (
    <>
      <Stack.Screen options={{ title }} />
      <ScrollView
        style={{ flex: 1, backgroundColor: palette.canvas }}
        contentContainerStyle={{ padding: 20 }}
      >
        <Text variant="titleLarge" style={{ fontWeight: '800', marginBottom: 18, color: palette.ink }}>
          {title}
        </Text>

        <SegmentedButtons
          value={type}
          onValueChange={(value) => setType(value as MovementType)}
          style={{ marginBottom: 16 }}
          buttons={[
            { value: 'in', label: 'Giriş' },
            { value: 'out', label: 'Çıkış' },
            { value: 'adjustment', label: 'Sayım' },
            { value: 'transfer', label: 'Transfer' },
          ]}
        />

        <Menu
          visible={whichMenu === 'product'}
          onDismiss={() => setWhichMenu(null)}
          anchor={
            <Button
              mode="outlined"
              icon="package-variant"
              onPress={() => setWhichMenu('product')}
              style={{ marginBottom: 14, borderRadius: 12 }}
            >
              {products.find((product) => product.id === productId)?.name ?? 'Ürün seçin'}
            </Button>
          }
        >
          {products.map((product) => (
            <Menu.Item
              key={product.id}
              title={product.name + ' · ' + product.code}
              onPress={() => {
                setProductId(product.id);
                setWhichMenu(null);
              }}
            />
          ))}
        </Menu>

        <Menu
          visible={whichMenu === 'warehouse'}
          onDismiss={() => setWhichMenu(null)}
          anchor={
            <Button
              mode="outlined"
              icon="warehouse"
              onPress={() => setWhichMenu('warehouse')}
              style={{ marginBottom: 14, borderRadius: 12 }}
            >
              {(type === 'transfer' ? 'Kaynak: ' : 'Depo: ') + (warehouses.find((warehouse) => warehouse.id === warehouseId)?.name ?? 'Depo seçin')}
            </Button>
          }
        >
          {warehouses.map((warehouse) => (
            <Menu.Item
              key={warehouse.id}
              title={warehouse.name}
              onPress={() => {
                setWarehouseId(warehouse.id);
                setWhichMenu(null);
              }}
            />
          ))}
        </Menu>

        {type === 'transfer' ? <Menu
          visible={whichMenu === 'destination'}
          onDismiss={() => setWhichMenu(null)}
          anchor={<Button mode="outlined" icon="warehouse" onPress={() => setWhichMenu('destination')} style={{ marginBottom: 14, borderRadius: 12 }}>Hedef: {warehouses.find((warehouse) => warehouse.id === destinationWarehouseId)?.name ?? 'Depo seçin'}</Button>}
        >{warehouses.filter((warehouse) => warehouse.id !== warehouseId).map((warehouse) => <Menu.Item key={warehouse.id} title={warehouse.name} onPress={() => { setDestinationWarehouseId(warehouse.id); setWhichMenu(null); }} />)}</Menu> : null}

        {type === 'adjustment' || type === 'transfer' ? (
          <Surface elevation={0} style={{ padding: 14, borderRadius: 14, backgroundColor: '#fff', marginBottom: 14 }}>
            <Text style={{ color: palette.muted }}>
              {type === 'transfer' ? 'Kaynak depodaki stok' : 'Sistemdeki mevcut stok'}: {currentStock === null ? '…' : currentStock}
            </Text>
            <Text style={{ color: palette.muted, marginTop: 4 }}>
              {type === 'transfer' ? 'Transfer miktarı kaynak depodan düşülür ve hedef depoya eklenir.' : 'Saydığınız gerçek miktarı girin; bu değer seçili depodaki stok miktarının yerine geçer.'}
            </Text>
          </Surface>
        ) : null}

        <TextInput
          label={type === 'adjustment' ? 'Sayım sonucu' : type === 'transfer' ? 'Transfer miktarı' : 'Miktar'}
          value={quantity}
          onChangeText={setQuantity}
          keyboardType="decimal-pad"
          mode="outlined"
          style={{ marginBottom: 14, backgroundColor: '#fff' }}
        />
        <TextInput
          label="Açıklama (isteğe bağlı)"
          value={note}
          onChangeText={setNote}
          mode="outlined"
          multiline
          style={{ marginBottom: 20, backgroundColor: '#fff' }}
        />

        {type !== 'adjustment' ? (
          <Surface elevation={0} style={{ padding: 16, borderRadius: 14, backgroundColor: '#fff', marginBottom: 18 }}>
            <Text style={{ color: palette.muted }}>
              {type === 'transfer' ? 'Transfer iki ayrı depo hareketi oluşturur ve yetersiz stokta işlem iptal edilir.' : 'Her işlem stok hareketi olarak kaydedilir. Çıkışta mevcut stoktan fazla miktara izin verilmez.'}
            </Text>
          </Surface>
        ) : null}
        <Button
          mode="contained"
          onPress={() => void save()}
          loading={saving}
          disabled={saving || !productId || !warehouseId || !quantity.trim() || (type === 'transfer' && (!destinationWarehouseId || destinationWarehouseId === warehouseId))}
          style={{ borderRadius: 12 }}
        >
          {type === 'adjustment' ? 'Sayımı kaydet' : type === 'transfer' ? 'Transferi kaydet' : 'İşlemi kaydet'}
        </Button>
      </ScrollView>
    </>
  );
}


