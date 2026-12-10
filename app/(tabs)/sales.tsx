import { useCallback, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Button, IconButton, Menu, Searchbar, Surface, Text, TextInput } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { addProductToCheck, defaultSaleQuantity, getActiveCheck, removeCheckItem, saleQuantityStep, setCheckItemQuantity, type Check, type CheckItem } from '@/services/saleService';
import { formatMoney } from '@/services/money';
import { productRepository } from '@/repositories/productRepository';
import { warehouseRepository, type Warehouse } from '@/repositories/warehouseRepository';
import type { Product } from '@/types/models';
import { palette } from '@/constants/theme';
import { stockAtWarehouse } from '@/services/stockService';
import { parseDecimalInput } from '@/services/decimalInput';

export default function Sales() {
  const router = useRouter();
  const [check, setCheck] = useState<Check | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState('');
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [active, allProducts, allWarehouses] = await Promise.all([getActiveCheck(), productRepository.list(), warehouseRepository.listActive()]);
      setCheck(active);
      setProducts(allProducts);
      setWarehouses(allWarehouses);
      setWarehouseId(current => current || allWarehouses[0]?.id || '');
    } catch (error) {
      Alert.alert('Satış açılamadı', error instanceof Error ? error.message : 'Aktif çek okunamadı.');
    }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase('tr');
    return (term ? products.filter(product => `${product.name} ${product.code} ${product.barcode ?? ''}`.toLocaleLowerCase('tr').includes(term)).slice(0, 12) : products.slice(0, 8));
  }, [products, query]);

  const add = async (product: Product) => {
    if (!check || !warehouseId || busy) return;
    setBusy(true);
    try {
      const available = await stockAtWarehouse(product.id, warehouseId);
      const quantity = defaultSaleQuantity(product.unit, available);
      if (quantity <= 0) throw new Error('Seçilen depoda satılabilir stok yok.');
      setCheck(await addProductToCheck({ checkId: check.id, productId: product.id, warehouseId, quantity }));
      setQuery('');
    }
    catch (error) { Alert.alert('Ürün eklenemedi', error instanceof Error ? error.message : 'Ürün çek içine eklenemedi.'); }
    finally { setBusy(false); }
  };

  const change = async (item: CheckItem, next: number) => {
    try {
      const updated = next <= 0 ? await removeCheckItem(item.id) : await setCheckItemQuantity(item.id, next);
      setCheck(updated);
      setQuantityDrafts(current => ({ ...current, [item.id]: next <= 0 ? '' : String(next) }));
    } catch (error) { Alert.alert('Miktar değişmedi', error instanceof Error ? error.message : 'Çek satırı güncellenemedi.'); }
  };

  const commitQuantity = async (item: CheckItem) => {
    const raw = quantityDrafts[item.id] ?? String(item.quantity);
    let parsed: number;
    try { parsed = parseDecimalInput(raw, { decimals: 3, allowZero: true, allowEmpty: true }); }
    catch {
      setQuantityDrafts(current => ({ ...current, [item.id]: String(item.quantity) }));
      Alert.alert('Miktar geçersiz', 'Sıfır veya daha büyük bir miktarı en fazla üç ondalık basamakla girin.');
      return;
    }
    await change(item, parsed);
  };

  const totalQuantity = check?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  return <View style={{ flex: 1, backgroundColor: palette.canvas, paddingTop: 56 }}>
    <View style={{ paddingHorizontal: 18 }}>
      <Text variant="headlineMedium" style={{ fontWeight: '800', color: palette.ink }}>Satış</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
        <Text style={{ color: palette.muted }}>{check?.checkNumber ?? 'Aktif çek hazırlanıyor'}</Text>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Button compact icon="barcode-scan" onPress={() => router.push({ pathname: '/scan', params: { returnTo: 'sale', warehouseId } })}>Tara</Button>
          <Button compact icon="history" onPress={() => router.push('/checks')}>Çekler</Button>
        </View>
      </View>
      <Menu visible={menu} onDismiss={() => setMenu(false)} anchor={<Button mode="outlined" icon="warehouse" onPress={() => setMenu(true)} style={{ alignSelf: 'flex-start', marginTop: 8, borderRadius: 10 }}>{warehouses.find(warehouse => warehouse.id === warehouseId)?.name ?? 'Depo seçin'}</Button>}>
        {warehouses.map(warehouse => <Menu.Item key={warehouse.id} title={warehouse.name} onPress={() => { setWarehouseId(warehouse.id); setMenu(false); }} />)}
      </Menu>
      <Searchbar placeholder="Ürün adı, kodu veya barkodu" value={query} onChangeText={setQuery} style={{ marginTop: 8, marginBottom: 6, borderRadius: 12, backgroundColor: '#fff' }} />
    </View>
    <FlatList data={filtered} keyExtractor={product => product.id} style={{ maxHeight: 190 }} contentContainerStyle={{ paddingHorizontal: 18 }} ListEmptyComponent={<Text style={{ color: palette.muted, padding: 12 }}>Ürün bulunamadı.</Text>} renderItem={({ item }) => <Pressable onPress={() => void add(item)}><View style={{ paddingVertical: 8, borderBottomWidth: 1, borderColor: palette.line, flexDirection: 'row', alignItems: 'center' }}><View style={{ flex: 1 }}><Text style={{ fontWeight: '700', color: palette.ink }}>{item.name}</Text><Text style={{ fontSize: 12, color: palette.muted }}>{item.code} · {formatMoney(Math.round(item.salePrice * 100))} / {item.unit}</Text></View><MaterialCommunityIcons name="plus-circle" color={palette.green} size={25} /></View></Pressable>} />
    <View style={{ paddingHorizontal: 18, paddingTop: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Text variant="titleMedium" style={{ fontWeight: '800' }}>Aktif çek · {check?.items.length ?? 0} kalem</Text>
      <Text style={{ fontSize: 12, color: palette.muted }}>{totalQuantity} toplam miktar</Text>
    </View>
    <FlatList data={check?.items ?? []} keyExtractor={item => item.id} contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 6, paddingBottom: 10, flexGrow: 1 }} ListEmptyComponent={<Surface elevation={0} style={{ marginTop: 12, padding: 20, borderRadius: 15, backgroundColor: '#fff', alignItems: 'center' }}><MaterialCommunityIcons name="cart-plus" color={palette.muted} size={30} /><Text style={{ fontWeight: '700', marginTop: 8 }}>Çek henüz boş</Text><Text style={{ color: palette.muted, marginTop: 3 }}>Ürün seçin veya barkod okutun.</Text></Surface>} renderItem={({ item }) => <Surface elevation={0} style={{ padding: 12, marginTop: 7, borderRadius: 13, backgroundColor: '#fff', borderColor: palette.line, borderWidth: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1 }}><Text style={{ fontWeight: '800', color: palette.ink }}>{item.productName}</Text><Text style={{ color: palette.muted, fontSize: 12, marginTop: 2 }}>{formatMoney(item.unitPriceMinor)} / {item.unit} · {formatMoney(item.lineTotalMinor)}</Text></View>
        <IconButton accessibilityLabel="Miktarı azalt" icon="minus" size={18} onPress={() => void change(item, Math.max(0, Math.round((item.quantity - saleQuantityStep(item.unit) + Number.EPSILON) * 1000) / 1000))} />
        <TextInput dense accessibilityLabel="Satış miktarı" value={quantityDrafts[item.id] ?? String(item.quantity)} onChangeText={value => setQuantityDrafts(current => ({ ...current, [item.id]: value }))} onBlur={() => void commitQuantity(item)} keyboardType="decimal-pad" style={{ width: 74, height: 42, textAlign: 'center', paddingHorizontal: 3, backgroundColor: '#fff' }} />
        <IconButton accessibilityLabel="Miktarı artır" icon="plus" size={18} onPress={() => void change(item, item.quantity + saleQuantityStep(item.unit))} />
      </View>
    </Surface>} />
    <Surface elevation={3} style={{ paddingHorizontal: 18, paddingTop: 14, paddingBottom: 20, backgroundColor: '#fff', borderTopWidth: 1, borderColor: palette.line }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 }}><Text style={{ color: palette.muted }}>{totalQuantity} toplam miktar</Text><Text variant="titleLarge" style={{ fontWeight: '900', color: palette.ink }}>{formatMoney(check?.grandTotalMinor ?? 0)}</Text></View>
      <Button mode="contained" icon="check" disabled={!check?.items.length || busy} onPress={() => router.push({ pathname: '/sale/finalize', params: { checkId: check!.id } })} style={{ borderRadius: 12 }}>Satışı tamamla</Button>
    </Surface>
  </View>;
}
