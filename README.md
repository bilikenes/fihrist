<div align="center">

<img src="src/assets/logo.png" alt="Fihrist logosu: büyüteç tutan ahtapot" width="160" />

# Fihrist

**Bilgisayarındaki her dosya ve klasör, yazdığın anda önünde.**

[![Son sürüm](https://img.shields.io/github/v/release/bilikenes/fihrist?color=C8A2C8&label=s%C3%BCr%C3%BCm)](https://github.com/bilikenes/fihrist/releases/latest)
[![CI](https://github.com/bilikenes/fihrist/actions/workflows/ci.yml/badge.svg)](https://github.com/bilikenes/fihrist/actions/workflows/ci.yml)
![Platform](https://img.shields.io/badge/platform-Windows-1c1b17)
![Tauri 2](https://img.shields.io/badge/Tauri-2-C8A2C8)

[İndir](https://github.com/bilikenes/fihrist/releases/latest) · [Özellikler](#özellikler) · [Arama sözdizimi](#arama-sözdizimi) · [Geliştirme](#geliştirme) · [Sürüm çıkarma](RELEASING.md)

</div>

---

## Fihrist nedir?

Windows'un kendi aramasını beklemekten yorulduysan Fihrist tam sana göre. Tüm sürücülerdeki dosya ve klasör adlarını
bellekte tutan küçük bir indeks kurar; sen yazdıkça sonuçlar anında listelenir.

Tauri 2 (Rust) ile yazıldığı için küçük ve hızlıdır. Yönetici izni istemez.

## Özellikler

- **Anında arama:** tüm sürücüler tek indekste, her tuşta sonuç güncellenir.
- **Güncel indeks:** dosya sistemi izleyicisi değişiklikleri anında uygular. Uygulama kapalıyken olanlar için NTFS
  değişiklik günlüğü okunur; açılışta sürücünün tamamı yeniden taranmaz, yalnızca değişen klasörlere bakılır.
- **Hızlı açılış:** kayıtlı indeks bir saniye içinde aranabilir hâle gelir. İlk çalıştırmadaki tek seferlik tarama
  yaklaşık 10–30 saniye sürer.
- **Güçlü sözdizimi:** joker karakter, tırnaklı ifade, uzantı ve yol filtresi, dışlama.
- **Klavye ile tam kontrol:** oklarla gez, <kbd>Enter</kbd> ile aç, <kbd>Ctrl</kbd>+<kbd>Enter</kbd> ile klasörde göster,
  <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> ile yolu kopyala.
- **Sürükle-bırak:** bir sonucu doğrudan başka bir uygulamaya sürükle.
- **Sağ tık menüsü:** aç, klasörde göster, adı veya üst klasör yolunu kopyala.
- **Arayüz:** özel pencere çubuğu ve hareketli bileşenler.
- **Otomatik güncelleme:** yeni sürümler imza doğrulamasıyla kendiliğinden kurulur.

## Kurulum

[Releases](https://github.com/bilikenes/fihrist/releases/latest) sayfasından `Fihrist_x.y.z_x64-setup.exe` dosyasını
indirip çalıştır. Yönetici izni gerekmez. Kurulumdan sonra güncellemeleri uygulama kendisi bulur.

> Kurulum dosyası henüz kod imzası taşımadığından Windows SmartScreen "Bilinmeyen yayımcı" uyarısı gösterebilir:
> **Ek bilgi → Yine de çalıştır**.

## Arama sözdizimi

[Everything](https://www.voidtools.com/)'in pratik bir alt kümesi desteklenir.

| Yazdığın | Ne bulur |
|---|---|
| `rapor 2024` | Adında iki kelime de geçenler (büyük/küçük harf fark etmez) |
| `"yıllık rapor"` | Tırnak içindeki boşluklu ifade |
| `*.pdf`, `rapor??.txt` | Joker karakterler, adın tamamıyla eşleşir |
| `projeler\rapor` | `\` ya da `/` içeren terim tam yolda aranır |
| `ext:pdf;docx` | Uzantıya göre |
| `file:` · `folder:` | Yalnızca dosyalar · yalnızca klasörler |
| `path:<metin>` | Yolun içinde geçenler |
| `!tmp` | Eşleşenleri dışarıda bırakır |

## Geliştirme

Gereksinimler: Node.js 20+, [Rust](https://rustup.rs) ve Tauri 2'nin [Windows ön koşulları](https://tauri.app/start/prerequisites/).

```bash
npm install
npm run tauri:dev     # geliştirme (sıcak yenileme)
npm run tauri:build   # Windows yükleyicisi (NSIS); imza anahtarı gerekir, bkz. RELEASING.md
cargo test --manifest-path src-tauri/Cargo.toml
```

| Klasör | İçerik |
|---|---|
| `src/` | React arayüzü (arama kutusu, sonuç listesi, güncelleyici) |
| `src/motionform/` | Hareketli arayüz bileşenleri |
| `src-tauri/src/index.rs` | Bellek içi dosya adı indeksi ve kaydı |
| `src-tauri/src/engine.rs` | Tarama, dosya sistemi izleyicisi ve indeksin güncel tutulması |
| `src-tauri/src/journal.rs` | NTFS değişiklik günlüğü okuma |
| `src-tauri/src/query.rs` | Arama sözdizimi ve eşleştirme |

## Görsel kimlik

Fihrist'in simgesi, elinde büyüteç tutan bir ahtapottur: sekiz kolu aynı anda sekiz çekmeceyi karıştırabilen bir
arşivci gibi, Fihrist de tüm sürücülerini aynı anda tarar ve aradığını önüne koyar. Çizim, lila zemin üzerinde
gravür diliyle hazırlanmıştır.

## Lisans

[MIT](LICENSE) © 2026 Enes Bilik. Üçüncü taraf bileşenlerin lisansları için [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) dosyasına bak.

---

<div align="center">
  <sub>© 2026 Enes Bilik</sub>
</div>
