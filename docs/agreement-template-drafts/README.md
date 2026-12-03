# Sözleşme şablonu taslakları

Bu klasördeki Markdown dosyaları, Postral yönetim panelindeki **Sözleşme Şablonları**
ekranına yapıştırılmak üzere hazırlanmış **taslaklardır**; hukuki inceleme yapılmadan
yayımlanmamalıdır. Yer tutucuların listesi ve şablon seçimi için
[agreement-templates.md](../architecture/agreement-templates.md) belgesine bakın.

| Dosya | Anahtar (`key`) | Önerilen kapsam |
| --- | --- | --- |
| `PRE_INFORMATION.tr-tr.md` | `PRE_INFORMATION` | `entityGroup=LOTUS_QB`, `entityName=QUESTION_BOOK`, `locale=tr-tr` |
| `DISTANCE_SALES.tr-tr.md` | `DISTANCE_SALES` | `entityGroup=LOTUS_QB`, `entityName=QUESTION_BOOK`, `locale=tr-tr` |

Lotus, kitap satışında bu iki anahtarın yayımlanmış bir şablonu yoksa satın almayı
başlatmaz. Köşeli parantezli alanlar (`[PLATFORM UNVANI]` gibi) yer tutucu değildir;
yayımlamadan önce elle doldurulmalıdır.
