import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Stack } from 'expo-router';
import { Button, PaperProvider, MD3DarkTheme, MD3LightTheme, Text } from 'react-native-paper';
import { StatusBar } from 'expo-status-bar';
import { getDb } from '@/database/db';
import { useAppStore } from '@/store/appStore';
import { palette } from '@/constants/theme';
import { startAutoSync } from '@/services/syncService';

export default function RootLayout() {
  const [ready, setReady] = useState(false);
  const [databaseError, setDatabaseError] = useState<string | null>(null);
  const dark = useAppStore((state) => state.dark);

  const initialize = useCallback(async () => {
    setDatabaseError(null);
    try {
      await getDb();
      setReady(true);
    } catch (error) {
      setDatabaseError(
        error instanceof Error ? error.message : 'Yerel veritabanı açılamadı.',
      );
    }
  }, []);

  useEffect(() => {
    void initialize();
    const stopSync = startAutoSync();
    return stopSync;
  }, [initialize]);

  const baseTheme = dark ? MD3DarkTheme : MD3LightTheme;
  const theme = {
    ...baseTheme,
    colors: {
      ...baseTheme.colors,
      primary: palette.green,
      background: dark ? '#111A15' : palette.canvas,
      surface: dark ? '#19241D' : palette.paper,
    },
  };

  if (!ready) {
    return (
      <PaperProvider theme={theme}>
        <StatusBar style={dark ? 'light' : 'dark'} />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: palette.canvas }}>
          {databaseError ? (
            <>
              <Text variant="titleLarge" style={{ fontWeight: '800', textAlign: 'center' }}>
                Veritabanı açılamadı
              </Text>
              <Text style={{ color: palette.muted, textAlign: 'center', marginTop: 8 }}>
                {databaseError}
              </Text>
              <Button mode="contained" onPress={() => void initialize()} style={{ marginTop: 18 }}>
                Yeniden dene
              </Button>
            </>
          ) : (
            <ActivityIndicator size="large" color={palette.green} />
          )}
        </View>
      </PaperProvider>
    );
  }

  return (
    <PaperProvider theme={theme}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="product/[id]" options={{ headerShown: true, title: 'Ürün detayı', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="scan" options={{ headerShown: true, title: 'Barkod okut', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="movement" options={{ headerShown: true, title: 'Stok işlemi', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="warehouse" options={{ headerShown: true, title: 'Depo yönetimi', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="categories" options={{ headerShown: true, title: 'Kategori yönetimi', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="report" options={{ headerShown: true, title: 'Stok raporu', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="checks" options={{ headerShown: true, title: 'Satış geçmişi', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="sync" options={{ headerShown: true, title: 'Senkronizasyon', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="admin" options={{ headerShown: true, title: 'Kullanıcı yönetimi', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="customers" options={{ headerShown: true, title: 'Müşteriler', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="customer/[id]" options={{ headerShown: true, title: 'Müşteri hesabı', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="sale/[id]" options={{ headerShown: true, title: 'Çek detayı', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="sale/finalize" options={{ headerShown: true, title: 'Satışı tamamla', headerBackTitle: 'Geri' }} />
        <Stack.Screen name="payments/new" options={{ headerShown: true, title: 'Ödeme al', headerBackTitle: 'Geri' }} />
      </Stack>
    </PaperProvider>
  );
}

