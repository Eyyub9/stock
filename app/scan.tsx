import { useRef, useState } from 'react';
import { Alert, Keyboard, StyleSheet, TextInput as NativeInput, View } from 'react-native';
import { useLocalSearchParams,useRouter } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import type { BarcodeScanningResult, BarcodeType } from 'expo-camera';
import { Button, Surface, Text } from 'react-native-paper';
import { productRepository } from '@/repositories/productRepository';
import { defaultSaleQuantity,getActiveCheck,addProductToCheck } from '@/services/saleService';
import { stockAtWarehouse } from '@/services/stockService';
import { PRODUCT_BARCODE_TYPES, resolveProductScanType, validateProductBarcode } from '@/services/barcode';
import { palette } from '@/constants/theme';

export default function Scan() {
  const [permission, requestPermission] = useCameraPermissions();
  const [locked, setLocked] = useState(false);
  const [barcode, setBarcode] = useState('');
  const params=useLocalSearchParams<{returnTo?:string;warehouseId?:string}>();
  const processing = useRef(false);
  const router = useRouter();

  const openProduct = async (value: string, type: BarcodeType | null) => {
    if (processing.current) return;
    processing.current = true;
    setLocked(true);

    const validation = validateProductBarcode(value, type);
    if (!validation.valid) {
      processing.current = false;
      setLocked(false);
      Alert.alert('Barkod okunamadı', validation.message);
      return;
    }

    setBarcode(value);
    try {
      const product = await productRepository.findByBarcode(value);
      if (product) {
        if(params.returnTo==='sale'){
          const warehouses=await (await import('@/repositories/warehouseRepository')).warehouseRepository.listActive();
          const warehouseId=params.warehouseId||warehouses[0]?.id;
          if(!warehouseId)throw new Error('Satış için önce aktif depo oluşturun.');
          const quantity=defaultSaleQuantity(product.unit,await stockAtWarehouse(product.id,warehouseId));
          if(quantity<=0)throw new Error('Bu depoda satılabilir stok yok.');
          const active=await getActiveCheck();
          await addProductToCheck({checkId:active.id,productId:product.id,warehouseId,quantity});
          router.back();
          return;
        }
        router.replace({
          pathname: '/product/[id]',
          params: { id: product.id },
        });
      } else {
        router.replace({
          pathname: '/product/[id]',
          params: {
            id: 'new',
            barcode: value,
            returnTo: params.returnTo,
            warehouseId: params.warehouseId,
            ...(type ? { barcodeType: type } : {}),
          },
        });
      }
    } catch (error) {
      processing.current = false;
      setLocked(false);
      Alert.alert(
        'Barkod aranamadı',
        error instanceof Error ? error.message : 'Ürün aranırken beklenmeyen bir hata oluştu.',
      );
    }
  };

  const onBarcodeScanned = (result: BarcodeScanningResult) => {
    const value = result.raw ?? result.data;
    const type = resolveProductScanType(result.type as BarcodeType, value);
    void openProduct(value, type);
  };

  const resetScan = () => {
    processing.current = false;
    setLocked(false);
    setBarcode('');
    Keyboard.dismiss();
  };

  if (!permission) return <View />;

  if (!permission.granted) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: palette.canvas }}>
        <Text variant="titleLarge" style={{ fontWeight: '800', marginBottom: 12 }}>
          Kamera izni gerekli
        </Text>
        <Text style={{ color: palette.muted, marginBottom: 20 }}>
          Barkod okutmak için kameraya erişim izni verin.
        </Text>
        <Button mode="contained" onPress={requestPermission}>Kamera izni ver</Button>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: '#101914' }}>
      <CameraView
        style={{ flex: 1 }}
        facing="back"
        onBarcodeScanned={locked ? undefined : onBarcodeScanned}
        barcodeScannerSettings={{ barcodeTypes: [...PRODUCT_BARCODE_TYPES] }}
        onMountError={({ message }) => Alert.alert('Kamera açılamadı', message)}
      />
      <View pointerEvents="none" style={styles.overlay}>
        <View style={styles.frame} />
        <Text style={{ color: '#fff', marginTop: 24, fontWeight: '600' }}>
          Barkodu çerçevenin içine hizalayın
        </Text>
        <Text style={{ color: '#E5F3EC', marginTop: 8, fontSize: 12 }}>
          EAN-13, EAN-8, UPC-A, UPC-E, Code 128 ve QR
        </Text>
      </View>
      <Surface elevation={2} style={{ padding: 16, backgroundColor: '#fff' }}>
        <Text style={{ fontWeight: '700', marginBottom: 8 }}>Harici okuyucu</Text>
        <NativeInput
          value={barcode}
          onChangeText={setBarcode}
          onSubmitEditing={(event) => void openProduct(event.nativeEvent.text, null)}
          placeholder="Barkod okutun veya yazın"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          style={{
            height: 44,
            borderWidth: 1,
            borderColor: palette.line,
            borderRadius: 10,
            paddingHorizontal: 12,
          }}
        />
        <Button mode="text" onPress={resetScan}>Yeniden tara</Button>
      </Surface>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    bottom: 168,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  frame: {
    width: 275,
    height: 180,
    borderWidth: 2,
    borderColor: '#A9E4C2',
    borderRadius: 20,
    backgroundColor: 'transparent',
  },
});

