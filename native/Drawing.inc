// Draws what the stand-ins put on a view, see petasos.draws in src/driver.js, and decodes images,
// with macOS or with Skia.
// Included by ImageRenderer.cpp.
#include <include/core/SkBlurTypes.h>
#include <include/effects/SkDashPathEffect.h>
#include <include/effects/SkGradientShader.h>
#include <include/effects/SkImageFilters.h>
#include <include/utils/SkParsePath.h>
#ifdef __APPLE__
#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>
#include <dlfcn.h>
#include <objc/message.h>
#include <objc/runtime.h>
#else
#include <include/codec/SkCodec.h>
#endif

namespace facebook::react {
namespace {
folly::dynamic drawing = nullptr; // view tag -> operations

// The content of a file or of a data: URI.
sk_sp<SkData> content(const std::string& path) {
  auto bytes = sk_sp<SkData>();
  if (path.starts_with("data:")) {
    const auto encoded = std::string_view(path).substr(path.find(',') + 1);
    size_t size = 0;
    if (SkBase64::Decode(encoded.data(), encoded.size(), nullptr, &size) == SkBase64::kNoError) {
      bytes = SkData::MakeUninitialized(size);
      if (SkBase64::Decode(encoded.data(), encoded.size(), bytes->writable_data(), &size) != SkBase64::kNoError) bytes = nullptr;
    }
  } else {
    bytes = SkData::MakeFromFileName((path.starts_with("file://") ? path.substr(7) : path).c_str());
  }
  return bytes;
}

#ifdef __APPLE__
template <typename T>
using Owned = std::unique_ptr<std::remove_pointer_t<T>, decltype(&CFRelease)>;
template <typename T>
Owned<T> owned(T value) { return {value, &CFRelease}; }

sk_sp<SkImage> toSkia(CGImageRef image) {
  SkBitmap bitmap;
  const auto width = CGImageGetWidth(image), height = CGImageGetHeight(image);
  if (!bitmap.tryAllocPixels(SkImageInfo::Make(static_cast<int>(width), static_cast<int>(height), kBGRA_8888_SkColorType, kPremul_SkAlphaType))) throw std::bad_alloc();
  bitmap.eraseColor(SK_ColorTRANSPARENT);
  auto space = owned(CGColorSpaceCreateWithName(kCGColorSpaceSRGB));
  auto context = owned(CGBitmapContextCreate(bitmap.getPixels(), width, height, 8, bitmap.rowBytes(), space.get(),
      static_cast<uint32_t>(kCGImageAlphaPremultipliedFirst) | static_cast<uint32_t>(kCGBitmapByteOrder32Little)));
  CGContextDrawImage(context.get(), CGRectMake(0, 0, width, height), image);
  bitmap.setImmutable();
  return SkImage::MakeFromBitmap(bitmap);
}

Owned<CGImageSourceRef> imageSource(const std::string& path) {
  const auto bytes = content(path);
  if (!bytes) return owned<CGImageSourceRef>(nullptr);
  auto data = owned(CFDataCreate(nullptr, static_cast<const UInt8*>(bytes->data()), static_cast<CFIndex>(bytes->size())));
  return owned(CGImageSourceCreateWithData(data.get(), nullptr));
}

// The first frame, turned as its EXIF data says.
// ponytail: at most 2000 pixels on the longer side, which is enough for one phone screen.
sk_sp<SkImage> decode(const std::string& path) {
  auto source = imageSource(path);
  if (!source) return nullptr;
  const int limit = 2000;
  auto most = owned(CFNumberCreate(nullptr, kCFNumberIntType, &limit));
  const void* keys[] = {kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform, kCGImageSourceThumbnailMaxPixelSize};
  const void* values[] = {kCFBooleanTrue, kCFBooleanTrue, most.get()};
  auto options = owned(CFDictionaryCreate(nullptr, keys, values, 3, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks));
  auto image = owned(CGImageSourceCreateThumbnailAtIndex(source.get(), 0, options.get()));
  return image ? toSkia(image.get()) : nullptr;
}

// "sf:<name>:<points>:<weight>". AppKit has the symbols of iOS and is only loaded when an app draws one.
sk_sp<SkImage> symbol(const std::string& uri) {
  static const bool loaded = dlopen("/System/Library/Frameworks/AppKit.framework/AppKit", RTLD_LAZY) != nullptr;
  if (!loaded) return nullptr;
  std::vector<std::string> parts;
  folly::split(':', uri, parts);
  const auto send = [](auto result, id target, const char* name, auto... args) {
    using Result = decltype(result);
    return reinterpret_cast<Result (*)(id, SEL, decltype(args)...)>(objc_msgSend)(target, sel_registerName(name), args...);
  };
  const auto type = [](const char* name) { return reinterpret_cast<id>(objc_getClass(name)); };
  const id none = nullptr;
  id name = send(none, type("NSString"), "stringWithUTF8String:", parts.at(1).c_str());
  id image = send(none, type("NSImage"), "imageWithSystemSymbolName:accessibilityDescription:", name, none);
  if (!image) return nullptr;
  constexpr double density = 3;
  id configuration = send(none, type("NSImageSymbolConfiguration"), "configurationWithPointSize:weight:",
      std::stod(parts.at(2)) * density, std::stod(parts.at(3)));
  image = send(none, image, "imageWithSymbolConfiguration:", configuration);
  auto* bits = send(static_cast<CGImageRef>(nullptr), image, "CGImageForProposedRect:context:hints:", static_cast<CGRect*>(nullptr), none, none);
  if (!bits) return nullptr;
  // The bitmap has the density of the computer's screen.
  const auto size = send(CGSize{}, image, "size");
  SkBitmap bitmap;
  bitmap.allocPixels(SkImageInfo::Make(static_cast<int>(std::ceil(size.width)), static_cast<int>(std::ceil(size.height)), kBGRA_8888_SkColorType, kPremul_SkAlphaType));
  bitmap.eraseColor(SK_ColorTRANSPARENT);
  SkCanvas canvas(bitmap);
  canvas.drawImageRect(toSkia(bits), SkRect::MakeWH(static_cast<float>(size.width), static_cast<float>(size.height)), SkSamplingOptions(SkFilterMode::kLinear, SkMipmapMode::kLinear));
  bitmap.setImmutable();
  return SkImage::MakeFromBitmap(bitmap);
}
#else
// The first frame, turned as its EXIF data says.
sk_sp<SkImage> decode(const std::string& path) {
  const auto codec = SkCodec::MakeFromData(content(path));
  if (!codec) return nullptr;
  SkBitmap bitmap;
  if (!bitmap.tryAllocPixels(codec->getInfo().makeColorType(kBGRA_8888_SkColorType).makeAlphaType(kPremul_SkAlphaType).makeColorSpace(SkColorSpace::MakeSRGB()))) throw std::bad_alloc();
  bitmap.eraseColor(SK_ColorTRANSPARENT);
  const auto result = codec->getPixels(bitmap.pixmap());
  if (result != SkCodec::kSuccess && result != SkCodec::kIncompleteInput) return nullptr;
  // The same limit as on macOS.
  const auto origin = codec->getOrigin();
  const bool turned = SkEncodedOriginSwapsWidthHeight(origin);
  const int width = turned ? bitmap.height() : bitmap.width(), height = turned ? bitmap.width() : bitmap.height();
  const float scale = std::min(1.0F, 2000.0F / static_cast<float>(std::max(width, height)));
  SkBitmap upright;
  upright.allocPixels(SkImageInfo::Make(std::max(1, static_cast<int>(std::lround(width * scale))), std::max(1, static_cast<int>(std::lround(height * scale))), kBGRA_8888_SkColorType, kPremul_SkAlphaType));
  upright.eraseColor(SK_ColorTRANSPARENT);
  SkCanvas canvas(upright);
  canvas.scale(static_cast<float>(upright.width()) / static_cast<float>(width), static_cast<float>(upright.height()) / static_cast<float>(height));
  canvas.concat(SkEncodedOriginToMatrix(origin, width, height));
  bitmap.setImmutable();
  canvas.drawImage(SkImage::MakeFromBitmap(bitmap), 0, 0, SkSamplingOptions(SkFilterMode::kLinear, SkMipmapMode::kLinear));
  upright.setImmutable();
  return SkImage::MakeFromBitmap(upright);
}

// SF Symbols only exist on macOS.
sk_sp<SkImage> symbol(const std::string& /*uri*/) { return nullptr; }
#endif

// Decoding is slow and a video draws the same image many times.
sk_sp<SkImage> cached(const std::string& uri, const AssetPathMap& assets, float blur = 0) {
  static std::unordered_map<std::string, sk_sp<SkImage>> images;
  const auto key = blur > 0 ? uri + "#" + std::to_string(blur) : uri;
  if (const auto found = images.find(key); found != images.end()) return found->second;
  sk_sp<SkImage> image;
  if (blur > 0) {
    if (const auto sharp = cached(uri, assets)) {
      // A blurred image has no detail, so a small one looks the same.
      constexpr int side = 200;
      SkBitmap small;
      const int height = std::max(1, side * sharp->height() / sharp->width());
      small.allocPixels(SkImageInfo::Make(side, height, kBGRA_8888_SkColorType, kPremul_SkAlphaType));
      SkCanvas canvas(small);
      SkPaint paint;
      const float sigma = blur * side / static_cast<float>(sharp->width());
      paint.setImageFilter(SkImageFilters::Blur(sigma, sigma, SkTileMode::kClamp, nullptr));
      canvas.drawImageRect(sharp, SkRect::MakeIWH(side, height), SkSamplingOptions(SkFilterMode::kLinear), &paint);
      small.setImmutable();
      image = SkImage::MakeFromBitmap(small);
    }
  } else if (uri.starts_with("sf:")) {
    image = symbol(uri);
  } else {
    const auto asset = assets.find(uri);
    const auto& path = asset == assets.end() ? uri : asset->second;
    if (!path.starts_with("http")) image = decode(path);
  }
  if (image || (!uri.starts_with("http") && !uri.starts_with("data:"))) images[key] = image;
  return image;
}

float number(const folly::dynamic& op, const char* name, float other = 0) {
  const auto* value = op.get_ptr(name);
  return value && value->isNumber() ? static_cast<float>(value->asDouble()) : other;
}
SkColor argb(const folly::dynamic& value) { return static_cast<SkColor>(static_cast<int64_t>(value.asDouble())); }
SkRect box(const folly::dynamic& r) {
  return SkRect::MakeXYWH(static_cast<float>(r[0].asDouble()), static_cast<float>(r[1].asDouble()), static_cast<float>(r[2].asDouble()), static_cast<float>(r[3].asDouble()));
}

void paintOperation(SkCanvas& canvas, const folly::dynamic& op, const AssetPathMap& assets) {
  SkPaint paint;
  paint.setAntiAlias(true);
  const float alpha = number(op, "alpha", 1);
  if (const auto* matrix = op.get_ptr("matrix")) {
    const auto at = [&](int i) { return static_cast<float>((*matrix)[i].asDouble()); };
    canvas.concat(SkMatrix::MakeAll(at(0), at(2), at(4), at(1), at(3), at(5), 0, 0, 1));
  }
  if (op.count("circle")) {
    const bool stroke = op.count("stroke");
    const auto value = SkColor4f::FromColor(argb(op[stroke ? "stroke" : "fill"]));
    paint.setColor4f({value.fR, value.fG, value.fB, value.fA * alpha}, nullptr);
    if (stroke) {
      paint.setStyle(SkPaint::kStroke_Style);
      paint.setStrokeWidth(number(op, "width", 1));
    }
    if (const float sigma = number(op, "blur"); sigma > 0) {
      paint.setMaskFilter(SkMaskFilter::MakeBlur(kNormal_SkBlurStyle, sigma));
    }
    canvas.drawCircle(number(op, "cx"), number(op, "cy"), number(op, "r"), paint);
  } else if (const auto* gradient = op.get_ptr("gradient")) {
    std::vector<SkColor> colors;
    std::vector<SkScalar> stops;
    for (const auto& c : *gradient) colors.push_back(argb(c));
    if (const auto* at = op.get_ptr("stops")) for (const auto& s : *at) stops.push_back(static_cast<SkScalar>(s.asDouble()));
    const auto line = box(op["line"]); // x1, y1, x2, y2
    const SkPoint ends[] = {{line.x(), line.y()}, {line.width(), line.height()}};
    paint.setShader(SkGradientShader::MakeLinear(ends, colors.data(), stops.size() == colors.size() ? stops.data() : nullptr, static_cast<int>(colors.size()), SkTileMode::kClamp));
    canvas.drawRect(box(op["rect"]), paint);
  } else if (const auto* uri = op.get_ptr("image")) {
    const auto image = cached(uri->asString(), assets, number(op, "blur"));
    if (!image) return;
    const auto rect = box(op["rect"]);
    const auto fit = op.getDefault("fit", "cover").asString();
    const auto width = static_cast<float>(image->width()), height = static_cast<float>(image->height());
    float sx = rect.width() / width, sy = rect.height() / height;
    if (fit == "cover") sx = sy = std::max(sx, sy);
    if (fit == "contain") sx = sy = std::min(sx, sy);
    if (fit == "scale-down") sx = sy = std::min(1.0F, std::min(sx, sy));
    if (fit == "none") sx = sy = 1;
    if (fit == "symbol") sx = sy = 1.0F / 3;
    if (const auto* tint = op.get_ptr("tint")) paint.setColorFilter(SkColorFilters::Blend(argb(*tint), SkBlendMode::kSrcIn));
    paint.setAlphaf(alpha);
    canvas.clipRect(rect, true);
    canvas.drawImageRect(image, SkRect::MakeXYWH(rect.centerX() - width * sx / 2, rect.centerY() - height * sy / 2, width * sx, height * sy), SkSamplingOptions(SkFilterMode::kLinear, SkMipmapMode::kLinear), &paint);
  } else if (const auto* text = op.get_ptr("text")) {
    auto attributes = TextAttributes::defaultTextAttributes();
    attributes.fontSize = number(op, "size", 14);
    attributes.fontWeight = static_cast<FontWeight>(static_cast<int>(number(op, "weight", 400)));
    attributes.foregroundColor = SharedColor(static_cast<Color>(argb(op["color"])));
    attributes.alignment = TextAlignment::Center;
    if (const auto* family = op.get_ptr("family")) attributes.fontFamily = family->asString();
    AttributedString string;
    string.appendFragment({.string = text->asString(), .textAttributes = attributes, .parentShadowView = {}});
    ParagraphAttributes paragraph;
    paragraph.maximumNumberOfLines = 1;
    const auto rect = box(op["rect"]);
    const auto layout = layoutText(&canvas, string, paragraph, rect.width());
    canvas.translate(rect.x(), rect.y() + (rect.height() - layout.measurement.size.height) / 2);
    paintText(&canvas, layout, rect.width());
  } else if (const auto* data = op.get_ptr("path")) {
    SkPath path;
    if (!SkParsePath::FromSVGString(data->asString().c_str(), &path)) return;
    if (number(op, "evenOdd") != 0) path.setFillType(SkPathFillType::kEvenOdd);
    if (const float blur = number(op, "backdrop"); blur > 0) {
      const auto filter = SkImageFilters::Blur(blur, blur, SkTileMode::kClamp, nullptr);
      canvas.save();
      canvas.clipPath(path, true);
      canvas.saveLayer(SkCanvas::SaveLayerRec(&path.getBounds(), nullptr, filter.get(), 0));
      canvas.restore();
      canvas.restore();
    }
    const auto color = [&](const char* name, const char* opacity) {
      const auto value = SkColor4f::FromColor(argb(op[name]));
      paint.setColor4f({value.fR, value.fG, value.fB, value.fA * number(op, opacity, 1) * alpha}, nullptr);
    };
    if (op.count("fill")) { color("fill", "fillOpacity"); canvas.drawPath(path, paint); }
    if (op.count("stroke")) {
      color("stroke", "strokeOpacity");
      paint.setStyle(SkPaint::kStroke_Style);
      paint.setStrokeWidth(number(op, "width", 1));
      paint.setStrokeCap(static_cast<SkPaint::Cap>(static_cast<int>(number(op, "cap"))));
      paint.setStrokeJoin(static_cast<SkPaint::Join>(static_cast<int>(number(op, "join"))));
      paint.setStrokeMiter(number(op, "miter", 4));
      if (const auto* dash = op.get_ptr("dash")) {
        std::vector<SkScalar> lengths;
        for (const auto& d : *dash) lengths.push_back(static_cast<SkScalar>(d.asDouble()));
        if (lengths.size() % 2 == 1) lengths.insert(lengths.end(), lengths.begin(), lengths.end());
        paint.setPathEffect(SkDashPathEffect::Make(lengths.data(), static_cast<int>(lengths.size()), number(op, "dashOffset")));
      }
      canvas.drawPath(path, paint);
    }
  }
}

// A view presented by the platform itself, such as a sheet: `scrim` dims what is behind it, and `raise` takes it out of its
// parents and puts it above the rest of the app.
const folly::dynamic* presentation(Tag tag) {
  const auto* operations = drawing.isObject() ? drawing.get_ptr(std::to_string(tag)) : nullptr;
  if (operations) for (const auto& op : *operations) if (op.count("scrim")) return &op;
  return nullptr;
}

std::vector<std::pair<const StubView*, SkMatrix>> raised;

// `over` draws the operations that go on top of the children.
void paintDrawing(SkCanvas& canvas, Tag tag, const SkRRect& bounds, const AssetPathMap& assets, bool over) {
  if (!drawing.isObject()) return;
  const auto* operations = drawing.get_ptr(std::to_string(tag));
  if (!operations) return;
  canvas.save();
  canvas.clipRRect(bounds, true);
  for (const auto& op : *operations) {
    if (op.count("scrim") || (number(op, "over") != 0) != over) continue;
    canvas.save();
    paintOperation(canvas, op, assets);
    canvas.restore();
  }
  canvas.restore();
}
} // namespace

void setDrawing(folly::dynamic operations) { drawing = std::move(operations); }

#ifdef __APPLE__
std::pair<int, int> imageSize(const std::string& path) {
  const auto source = imageSource(path);
  const auto properties = owned(source ? CGImageSourceCopyPropertiesAtIndex(source.get(), 0, nullptr) : nullptr);
  if (!properties) return {0, 0};
  const auto read = [&](CFStringRef name) {
    int value = 0;
    const auto* found = static_cast<CFNumberRef>(CFDictionaryGetValue(properties.get(), name));
    if (found) CFNumberGetValue(found, kCFNumberIntType, &value);
    return value;
  };
  const int width = read(kCGImagePropertyPixelWidth), height = read(kCGImagePropertyPixelHeight);
  return read(kCGImagePropertyOrientation) > 4 ? std::pair{height, width} : std::pair{width, height};
}
#else
std::pair<int, int> imageSize(const std::string& path) {
  const auto codec = SkCodec::MakeFromData(content(path));
  if (!codec) return {0, 0};
  const auto size = codec->dimensions();
  return SkEncodedOriginSwapsWidthHeight(codec->getOrigin()) ? std::pair{size.height(), size.width()} : std::pair{size.width(), size.height()};
}
#endif
} // namespace facebook::react
