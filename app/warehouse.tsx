import { useCallback, useState } from 'react';
import { Alert, ScrollView } from 'react-native';
import { Stack, useFocusEffect } from 'expo-router';
import { Button, Surface, Text, TextInput } from 'react-native-paper';
import { warehouseRepository, type Warehouse } from '@/repositories/warehouseRepository';
import { useAppStore } from '@/store/appStore';
import { palette } from '@/constants/theme';

export default function WarehouseScreen() {
  const role = useAppStore((state) => state.role);
  const [rows, setRows] = useState<Warehouse[]>([]);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');
  const [description, setDescription] = useState('');

  const load = useCallback(async () => {
    try {
      setRows(await warehouseRepository.listActive());
    } catch (error) {
      Alert.alert(
        'Depolar yüklenemedi',
        error instanceof Error ? error.message : 'Depo listesi okunamadı.',
      );
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const add = async () => {
    try {
      await warehouseRepository.create({ name, code, address, description }, role);
      setName('');
      setCode('');
      setAddress('');
      setDescription('');
      await load();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Depo eklenemedi.';
      Alert.alert(
        'Depo eklenemedi',
        message.includes('UNIQUE') ? 'Bu depo kodu zaten kayıtlı.' : message,
      );
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Depo yönetimi' }} />
      <ScrollView
        style={{ flex: 1, backgroundColor: palette.canvas }}
        contentContainerStyle={{ padding: 20 }}
      >
        <Text variant="titleLarge" style={{ fontWeight: '800', color: palette.ink, marginBottom: 16 }}>
          Depolar
        </Text>
        {rows.map((row) => (
          <Surface
            key={row.id}
            elevation={0}
            style={{
              padding: 16,
              borderRadius: 14,
              backgroundColor: '#fff',
              borderColor: palette.line,
              borderWidth: 1,
              marginBottom: 10,
            }}
          >
            <Text style={{ fontWeight: '800', color: palette.ink }}>{row.name}</Text>
            <Text style={{ color: palette.muted, marginTop: 3 }}>
              {row.code}{row.address ? ' · ' + row.address : ''}
            </Text>
            {row.description ? (
              <Text style={{ color: palette.muted, marginTop: 3 }}>{row.description}</Text>
            ) : null}
          </Surface>
        ))}

        <Text variant="titleMedium" style={{ fontWeight: '800', marginTop: 14, marginBottom: 12 }}>
          Yeni depo
        </Text>
        <TextInput
          label="Depo adı"
          value={name}
          onChangeText={setName}
          mode="outlined"
          style={{ marginBottom: 10, backgroundColor: '#fff' }}
        />
        <TextInput
          label="Depo kodu"
          value={code}
          onChangeText={setCode}
          autoCapitalize="characters"
          mode="outlined"
          style={{ marginBottom: 10, backgroundColor: '#fff' }}
        />
        <TextInput
          label="Adres"
          value={address}
          onChangeText={setAddress}
          mode="outlined"
          style={{ marginBottom: 10, backgroundColor: '#fff' }}
        />
        <TextInput
          label="Açıklama"
          value={description}
          onChangeText={setDescription}
          mode="outlined"
          style={{ marginBottom: 14, backgroundColor: '#fff' }}
        />
        <Button
          mode="contained"
          onPress={() => void add()}
          disabled={role === 'staff'}
          style={{ borderRadius: 12 }}
        >
          Depo ekle
        </Button>
        {role === 'staff' ? (
          <Text style={{ color: palette.muted, marginTop: 8 }}>
            Depo yönetimi için yetkili rol gerekir.
          </Text>
        ) : null}
      </ScrollView>
    </>
  );
}
