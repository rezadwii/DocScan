# DocScan Android (APK Project)

Proyek Android siap build yang membungkus aplikasi **DocScan** dengan WebView modern (`WebViewAssetLoader`), dukungan izin kamera native, galeri foto, serta penyimpanan PDF & JPG langsung ke folder `Downloads/DocScan` di HP Android.

## Cara 1: Build APK via GitHub Actions (Tanpa Install Android Studio)
1. Buat repository baru di GitHub, lalu upload seluruh isi folder `docscan-android` ini.
2. Buka tab **Actions** di repository GitHub Anda.
3. Jalankan workflow **Build DocScan Android APK** (otomatis berjalan saat push).
4. Setelah selesai, unduh file **`DocScan-debug-apk`** dari bagian **Artifacts**, ekstrak, lalu install `app-debug.apk` di HP Android Anda.

## Cara 2: Build APK via Android Studio (Lokal)
1. Buka aplikasi **Android Studio**.
2. Pilih **Open** → arahkan ke folder `docscan-android`.
3. Tunggu proses *Gradle Sync* selesai.
4. Klik menu **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
5. File APK akan tersedia di `app/build/outputs/apk/debug/app-debug.apk`.
