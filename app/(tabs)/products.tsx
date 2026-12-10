import { useCallback, useRef, useState } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { FAB, Searchbar, Text, Surface } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { productRepository } from '@/repositories/productRepository';
import { productStockMap } from '@/services/stockService';
import type { Product } from '@/types/models';
import { palette } from '@/constants/theme';

export default function Products() {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<Product[]>([]);
  const [stocks, setStocks] = useState<Record<string, number>>({});
  const [refreshing, setRefreshing] = useState(false);
  const router = useRouter();
  const requestSequence = useRef(0);

  const load = useCallback(async () => {
    const requestId = requestSequence.current + 1;
    requestSequence.current = requestId;
    setRefreshing(true);
    try {
      const products = await productRepository.list(query);
      const productIds = products.map((product) => product.id);
      const stockByProduct = await productStockMap(productIds);
      if (requestSequence.current !== requestId) return;
      setRows(products);
      setStocks(stockByProduct);
    } catch (error) {
      Alert.alert(
        'Ürünler yüklenemedi',
        error instanceof Error ? error.message : 'Ürün listesi okunamadı.',
      );
    } finally {
      if (requestSequence.current === requestId) setRefreshing(false);
    }
  }, [query]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const renderProduct = ({ item }: { item: Product }) => {
    const stock = stocks[item.id] ?? 0;
    const critical = item.minStock > 0 && stock <= item.minStock;

    return (
      <Pressable onPress={() => router.push({ pathname: '/product/[id]', params: { id: item.id } })}>
        <Surface
          elevation={0}
          style={{
            padding: 15,
            marginBottom: 10,
            borderRadius: 16,
            backgroundColor: '#fff',
            borderWidth: 1,
            borderColor: palette.line,
          }}
        >
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 14,
                backgroundColor: palette.greenSoft,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <MaterialCommunityIcons
                name="package-variant-closed"
                size={23}
                color={palette.green}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '800', color: palette.ink }}>{item.name}</Text>
              <Text style={{ fontSize: 12, color: palette.muted, marginTop: 2 }}>
                {item.code} · {item.category}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ fontWeight: '800', color: critical ? palette.red : palette.ink }}>
                {stock} {item.unit}
              </Text>
              <Text style={{ fontSize: 11, color: palette.muted }}>mevcut</Text>
            </View>
          </View>
        </Surface>
      </Pressable>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: palette.canvas, paddingTop: 58 }}>
      <View style={{ paddingHorizontal: 20, marginBottom: 14 }}>
        <Text variant="headlineMedium" style={{ fontWeight: '800', color: palette.ink }}>
          Ürünler
        </Text>
        <Text style={{ color: palette.muted, marginTop: 3 }}>{rows.length} aktif ürün</Text>
        <Searchbar
          placeholder="Ürün, kod veya barkod ara"
          value={query}
          onChangeText={setQuery}
          style={{ marginTop: 18, borderRadius: 14, backgroundColor: '#fff' }}
        />
      </View>

      <FlatList
        data={rows}
        renderItem={renderProduct}
        keyExtractor={(item) => item.id}
        refreshing={refreshing}
        onRefresh={() => void load()}
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 100, flexGrow: 1 }}
        ListEmptyComponent={
          <Text style={{ color: palette.muted, textAlign: 'center', marginTop: 40 }}>
            Ürün bulunamadı. Yeni ürün ekleyebilirsiniz.
          </Text>
        }
      />
      <FAB
        icon="plus"
        label="Ürün ekle"
        onPress={() => router.push('/product/new')}
        style={{ position: 'absolute', right: 18, bottom: 18, backgroundColor: palette.green }}
        color="#fff"
      />
    </View>
  );
}



