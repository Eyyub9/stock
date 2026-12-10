import { useCallback, useState } from 'react';
import { Alert, ScrollView } from 'react-native';
import { Stack, useFocusEffect } from 'expo-router';
import { Button, Surface, Text, TextInput } from 'react-native-paper';
import { categoryRepository, type Category } from '@/repositories/categoryRepository';
import { useAppStore } from '@/store/appStore';
import { palette } from '@/constants/theme';

export default function Categories() {
  const role = useAppStore((state) => state.role);
  const [categories, setCategories] = useState<Category[]>([]);
  const [name, setName] = useState('');

  const load = useCallback(async () => {
    try {
      setCategories(await categoryRepository.list());
    } catch (error) {
      Alert.alert(
        'Kategoriler yüklenemedi',
        error instanceof Error ? error.message : 'Kategori listesi okunamadı.',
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
      await categoryRepository.create(name, role);
      setName('');
      await load();
    } catch (error) {
      Alert.alert(
        'Kategori eklenemedi',
        error instanceof Error ? error.message : 'Kategori kaydedilemedi.',
      );
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Kategori yönetimi' }} />
      <ScrollView
        style={{ flex: 1, backgroundColor: palette.canvas }}
        contentContainerStyle={{ padding: 20 }}
      >
        <Text variant="titleLarge" style={{ fontWeight: '800', color: palette.ink, marginBottom: 16 }}>
          Kategoriler
        </Text>
        {categories.map((category) => (
          <Surface
            key={category.id}
            elevation={0}
            style={{
              padding: 15,
              borderRadius: 14,
              backgroundColor: '#fff',
              borderWidth: 1,
              borderColor: palette.line,
              marginBottom: 9,
            }}
          >
            <Text style={{ fontWeight: '700', color: palette.ink }}>{category.name}</Text>
          </Surface>
        ))}
        <Text variant="titleMedium" style={{ fontWeight: '800', marginTop: 16, marginBottom: 12 }}>
          Yeni kategori
        </Text>
        <TextInput
          label="Kategori adı"
          value={name}
          onChangeText={setName}
          mode="outlined"
          style={{ backgroundColor: '#fff', marginBottom: 12 }}
        />
        <Button
          mode="contained"
          onPress={() => void add()}
          disabled={role === 'staff' || !name.trim()}
          style={{ borderRadius: 12 }}
        >
          Kategori ekle
        </Button>
        {role === 'staff' ? (
          <Text style={{ color: palette.muted, marginTop: 8 }}>
            Kategori eklemek için Yönetici veya Depo Sorumlusu rolü gerekir.
          </Text>
        ) : null}
      </ScrollView>
    </>
  );
}
