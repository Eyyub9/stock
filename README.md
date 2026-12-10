# Hırdavat Stok ve Satış

Expo SDK 58, React Native, Expo Router ve SQLite kullanan çevrimdışı öncelikli Android uygulaması. SQLite telefondaki ana çalışma veritabanıdır. Proje kökündeki `backend/` ayrı FastAPI, SQLAlchemy 2 ve PostgreSQL uygulamasıdır.

## Mobil uygulama

```powershell
npm install
npm run check
npx expo start --clear
```

Android emülatörü için Metro menüsünden Android'i açın veya `npx expo start --android` kullanın. Gerçek Android cihazda ve bilgisayarda aynı yerel ağa bağlanın. Cihazın Ayarlar > Senkronizasyon ekranına bilgisayarın yerel IPv4 adresini `http://192.168.x.x:8000` biçiminde girin. Android emülatöründe varsayılan API adresi `http://10.0.2.2:8000` olur.

Kamera ile barkod okutma ve ürün fotoğrafı çekme native Android izinleri kullanır; bu özellikler gerçek cihazda veya development build'de ayrıca doğrulanmalıdır.

## Backend ve PostgreSQL

`backend/.env` mevcut PostgreSQL bağlantısı ve ilk admin yapılandırması için kullanılır. Dosyayı kopyalamayın, silmeyin veya uygulama koduna değerlerini taşımayın. Backend `.env` dosyasını çalışma dizini olarak `backend/` kullanıldığında yükler.

```powershell
cd backend
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m alembic upgrade head
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Compose dosyasındaki `db` servisi ayrı bir PostgreSQL 16 konteyneri ve ayrı bir volume oluşturur. Mevcut Windows PostgreSQL kurulumunu kullanırken bu compose servisini başlatmayın. API’yi Docker’da çalıştırmak için ayrıca container’dan mevcut PostgreSQL host’una erişen bir `DATABASE_URL` yapılandırılmalıdır.

API `http://localhost:8000`, OpenAPI arayüzü `http://localhost:8000/docs` adresindedir. İlk admin, mevcut `.env` ayarlarıyla yalnızca yoksa oluşturulur; sonraki başlangıçlarda parola değiştirilmez. Yönetici ve depo sorumlusu rolleri backend’de doğrulanır. Kullanıcı verileri PostgreSQL’de kullanıcıya bağlanır; eski kullanıcı sahibi belirsiz satırlar `NULL` bırakılır ve hiçbir hesaba gösterilmez.

Gerçek Android cihazda bilgisayarın yerel IPv4 adresini Senkronizasyon ekranına girin. Kullanıcı giriş yaptıktan sonra o hesaba ait ayrı SQLite dosyası açılır; çıkışta misafir veritabanına geçilir. Önceki `warehouse.db` dosyası silinmez veya otomatik olarak bir hesaba atanmaz. Para birimi AZN’dir.

## Veri ve eşitleme

Yerel SQLite sürümü 5'tir. Migration mevcut ürünleri, depoları, kategorileri, stokları ve hareketleri silmeden önceki şemadan yükseltir. Depoların sunucu kimliği yerel kimlikten ayrı saklanır; aynı kodlu varsayılan depolar farklı cihazlarda tek merkezi depoya bağlanır. Başlangıç stok görüntüsü sunucuya önce gönderilir; daha eski stok hareketleri tarihçe olarak eklenir ama miktara ikinci kez uygulanmaz. Daha yeni hareketler sunucu stoğunu değiştirir. Satış çekinde sunucu tüm ürün stoklarını ve ilk ödemeleri tek transaction ile kaydeder; bir kalemde stok yetersizse satışın tamamı geri alınır.

Outbox kayıtları öncelik sırasıyla gönderilir: depo ve kategori, müşteri, ürün, başlangıç stok görüntüsü, çek, stok hareketi, depo transferi ve ödeme. Ağ hataları artan bekleme süresiyle yeniden denenir. Başarısız kayıtlar silinmez. Depo transferi iki hareketi ve stok bakiyelerini tek backend transaction içinde işler. Ürün fotoğrafları kullanıcıya özel dosya alanına yüklenir; dosya indirme ve yükleme giriş doğrulamasıyla korunur.

## Kontroller

- `npm run check`: TypeScript kontrolü.
- `npm run test:sqlite`: Node.js SQLite ile mevcut satırların korunması, satış hareketi kısıtları ve transaction rollback kontrolü.
- `npm run test:decimal`: virgül/nokta ile miktar ve AZN giriş doğrulaması.
- `npx expo config --type public`: Expo yapılandırması.
- `npx expo install --check`: SDK paket uyumu.
- `npx expo export --platform android --clear`: Android Metro bundle dışa aktarımı.
- Backend testleri: `cd backend; python -m pytest`.

`npx expo export --platform android --clear` Android Hermes bundle'ını oluşturur. Bu işlem imzalı APK/AAB üretmez. Kamera ve gerçek cihaz yerel ağ testi fiziksel Android cihazda ayrıca yapılmalıdır.
