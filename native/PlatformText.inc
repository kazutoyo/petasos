// Included in TextLayout.cpp to share the font registry and shaping cache.
}  // namespace facebook::react
#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>
#else
#include <unicode/locid.h>
#include <unicode/unistr.h>
#endif
namespace facebook::react {
namespace {
using Fragment = AttributedString::Fragment;

struct Piece {
  const Fragment* fragment;
  std::string text;
  ShapedText shaped;
  SkUnichar first;
  SkUnichar last;
  Float gap{};
  Float indent{};
  bool emergency{};
  bool space() const { return first == ' ' || first == '\t'; }
};

SkUnichar scalar(const std::string& text, size_t start) {
  auto bytes = std::span(text.data(), text.size());
  auto cursor = bytes.subspan(start).data();
  return SkUTF::NextUTF8(&cursor, std::to_address(bytes.end()));
}

bool ideographic(SkUnichar c) {
  return (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) ||
         (c >= 0xff01 && c <= 0xffef) || (c >= 0x20000 && c <= 0x323af);
}

bool contains(std::u32string_view chars, SkUnichar c) {
  return chars.find(static_cast<char32_t>(c)) != chars.npos;
}

bool openMark(SkUnichar c) { return contains(U"「『（【〈《［", c); }
bool closeMark(SkUnichar c) { return contains(U"。、」』）】〉》］，．", c); }

bool boundary(SkUnichar a, SkUnichar b) {
  if (openMark(a) || closeMark(b) || contains(U"！？：；", b)) return false;
  if (!ios && contains(U"ーぁぃぅぇぉっゃゅょァィゥェォッャュョ", b))
    return false;
  if (a == '-' && !(b >= '0' && b <= '9')) return true;
  if (a == '/' && b != '/') return true;
  if (!ios && b == '/' && a != '/') return true;
  if (!ios && b == '.' && !(a >= '0' && a <= '9')) return true;
  return ideographic(a) || ideographic(b) || hasDefaultEmojiPresentation(a) ||
         hasDefaultEmojiPresentation(b);
}

void split(std::vector<Piece>& pieces, const Fragment& fragment, Float limit) {
  const auto& text = fragment.string;
  const auto& style = fragment.textAttributes;
  const auto font = applyFont(nullptr, style);
  if (fragment.isAttachment()) {
    pieces.push_back(
        {&fragment,
         {},
         {fragment.parentShadowView.layoutMetrics.frame.size.width, nullptr},
         0xfffc,
         0xfffc});
    return;
  }
  // Shape unbroken Latin together so kerning across spaces is preserved.
  if (ios && !text.empty() && text.size() <= 1024 &&
      text.find('\n') == text.npos &&
      std::ranges::all_of(text, [](unsigned char c) { return c < 128; })) {
    auto run = shape(font, text, style);
    if (run.width <= limit && text.find_first_of("/-") == text.npos &&
        text.front() != ' ' && text.back() != ' ') {
      pieces.push_back(
          {&fragment, text, std::move(run), text.front(), text.back()});
      return;
    }
  }
  for (size_t i = 0; i < text.size();) {
    const auto first = scalar(text, i);
    auto last = first;
    auto end = nextTextUnitEnd(text, i);
    while (end < text.size() && !contains(U" \t\n", last) &&
           !ideographic(last)) {
      const auto next = scalar(text, end);
      if (contains(U" \t\n", next) || ideographic(next) || boundary(last, next))
        break;
      end = nextTextUnitEnd(text, end);
      last = next;
    }
    auto token = text.substr(i, end - i);
    auto shaped = first == '\n' ? ShapedText{} : shape(font, token, style);
    if (ios && shaped.width > limit && last == '/' && token.size() > 1 &&
        token.find_first_not_of('/') != token.npos) {
      --end;
      token.pop_back();
      last = scalar(token, token.find_last_not_of('/'));
      shaped = shape(font, token, style);
    }
    if (ideographic(first)) {
      // The iOS interface fallback is scaled to the primary font. Adjacent
      // punctuation shares the blank half of a full-width cell.
      Float em = ios ? .93545f : 1.f;
      const auto prev = pieces.empty() ? 0 : pieces.back().last;
      if (openMark(first) && closeMark(prev)) em = ios ? .633f : .5f;
      if (ios && closeMark(first) && end < text.size()) {
        em = openMark(scalar(text, end)) ? .467725f : .967725f;
      }
      if (closeMark(first) && closeMark(prev)) em = ios ? .467725f : .5f;
      if (ios && closeMark(first) && end < text.size() &&
          closeMark(scalar(text, end)))
        em = .93545f;
      if (ios && openMark(first) && (pieces.empty() || prev == '\n'))
        em = .633f;
      if (!ios && end < text.size() && ideographic(scalar(text, end))) {
        auto pair = text.substr(i, nextTextUnitEnd(text, end) - i);
        auto kern = shape(font, pair, style).width -
                    2 * (font.getSize() + (std::isfinite(style.letterSpacing)
                                               ? style.letterSpacing
                                               : 0));
        if (std::abs(kern) < .2f * font.getSize()) em += kern / font.getSize();
      }
      shaped.width =
          em * font.getSize() +
          (std::isfinite(style.letterSpacing) ? style.letterSpacing : 0);
    }
    // Minikin resorts to grapheme boundaries when an entire compound overflows.
    bool compound = false;
    if (!ios && last == '-') {
      const auto wordEnd = text.find_first_of(" \t\n", i);
      const auto word = text.substr(i, wordEnd - i);
      if (shape(font, word, style).width > limit) {
        compound = true;
        end = i + word.size();
      }
    }
    if ((compound || shaped.width > limit) && nextTextUnitEnd(text, i) < end) {
      for (; i < end;) {
        const auto next = nextTextUnitEnd(text, i);
        auto unit = text.substr(i, next - i);
        pieces.push_back({&fragment, unit, shape(font, unit, style),
                          scalar(text, i), scalar(text, i), 0, 0, next < end});
        i = next;
      }
    } else {
      pieces.push_back(
          {&fragment, std::move(token), std::move(shaped), first, last});
      i = end;
    }
  }
}

Float trim(const Piece& p) {
  if (!ios) {
    auto spacing = p.fragment->textAttributes.letterSpacing;
    return std::isfinite(spacing) ? spacing : 0;
  }
  if (!closeMark(p.last)) return 0;
  return p.shaped.width -
         applyFont(nullptr, p.fragment->textAttributes).getSize() * .467725f;
}

// Android's high-quality strategy minimizes squared unused space, excluding
// the last line. Prefer a word boundary over splitting a hyphenated word.
std::vector<size_t> breaks(std::span<const Piece> pieces, Float limit,
                           bool optimal) {
  const auto n = pieces.size();
  std::vector<size_t> next(n);
  std::vector<double> cost(n + 1);
  for (size_t i = n; i-- > 0;) {
    Float width = 0, visible = 0;
    cost[i] = std::numeric_limits<double>::infinity();
    next[i] = i + 1;
    for (size_t j = i; j < n; ++j) {
      const auto& p = pieces[j];
      width += p.shaped.width + (i == j ? 0 : p.gap);
      if (!p.space()) visible = width - trim(p);
      if (!ios && j + 1 < n) visible -= pieces[j + 1].indent;
      if (visible + (ios ? 0 : pieces[i].indent) > limit + .001f && j > i)
        break;
      const bool end = j + 1 == n;
      if (!end && pieces[j + 1].space()) continue;
      const bool legal = p.emergency || end || p.space() ||
                         boundary(p.last, pieces[j + 1].first);
      if (!legal && next[i] > i + 1) continue;
      double score = 0;
      if (!end) {
        const auto slack = limit - visible - pieces[i].indent;
        score = cost[j + 1] + slack * slack;
        if (!legal || p.emergency) score += 1e8;
        if (p.emergency && p.last != '-') score += slack * slack;
        if (p.last == '/' && p.text.size() == 1) score += limit * limit;

        if (p.last == '/' && p.text.size() > 1) score += limit * limit * .02f;
        if (p.last == '/' || pieces[j + 1].first == '/' ||
            pieces[j + 1].first == '.') {
          score += .5f * limit *
                   applyFont(nullptr, p.fragment->textAttributes).getSize();
        }
        if (pieces[j + 1].first == '.') score += limit * limit * .02f;
        if (p.last == '-' && !p.emergency) score += limit * limit * 2;
      }
      if (score <= cost[i] || (!optimal && legal)) {
        cost[i] = score;
        next[i] = j + 1;
      }
    }
  }
  return next;
}

bool isCustomFont(const std::string& family) {
  if (family.empty()) return false;
  auto& registry = fontRegistry();
  std::lock_guard lock(registry.mutex);
  return std::ranges::find(customFamilies, family) != customFamilies.end();
}

void metrics(TextLine& line, const TextAttributes& style, bool cjk, bool first,
             bool last, bool simple) {
  auto font = applyFont(nullptr, style);
  const auto size = font.getSize();
  const auto specified = style.lineHeight * getFontSizeMultiplier(style);
  SkFontMetrics m{};
  font.getMetrics(&m);
  const bool custom = isCustomFont(style.fontFamily);
  Float a, d;
  if (ios) {
    if (custom) {
      // SkFontMetrics::fAscent is negative (above baseline), fDescent is positive.
      a = -m.fAscent;
      d = m.fDescent;
    } else {
      a = size * .9521484375f;
      d = size * .2412109375f;
    }
    if (std::isfinite(specified)) {
      d += std::max(0.f, (specified - a - d) / 2);
      a = specified - d;
    }
  } else {
    const auto px = std::round(size * density);
    if (custom) {
      a = std::round(-m.fAscent * density);
      d = std::round(m.fDescent * density);
      if (std::isfinite(specified)) {
        const auto height = std::ceil(specified * density - .001f);
        a += std::ceil((height - a - d) / 2);
        d = height - a;
      } else {
        if (first && m.fTop < m.fAscent) a = std::ceil(-m.fTop * density);
        if (last && m.fBottom > m.fDescent) d = std::ceil(m.fBottom * density);
      }
    } else {
      a = std::round(px * (cjk ? 1.16f : .927734375f));
      d = std::round(px * (cjk ? .288f : .244140625f));
      if (std::isfinite(specified)) {
        const auto height = std::ceil(specified * density - .001f);
        a += std::ceil((height - a - d) / 2);
        d = height - a;
      } else if (cjk) {
        a = simple ? std::ceil(px * 1.16f) : std::round(px * 1.16f);
        d = simple ? std::ceil(px * .288f) : std::round(px * .288f);
      } else {
        if (first) a = std::ceil(px * 1.0562f);
        if (last) d = std::ceil(px * .271f);
      }
    }
    a /= density;
    d /= density;
  }
  if (custom && !std::isfinite(specified) && line.ascent > 0) {
    const Float prevDescent = line.height - line.ascent;
    line.ascent = std::max(line.ascent, a);
    line.height = std::max(line.height, line.ascent + std::max(prevDescent, d));
  } else {
    line.ascent = std::max(line.ascent, a);
    line.height = std::max(line.height, a + d);
  }
  line.capHeight = std::max(line.capHeight, m.fCapHeight);
  line.xHeight = std::max(line.xHeight, m.fXHeight);
}

std::string cased(const std::string& text, bool upper) {
#ifdef __APPLE__
  auto* string = CFStringCreateMutable(nullptr, 0);
  CFStringAppendCString(string, text.c_str(), kCFStringEncodingUTF8);
  upper ? CFStringUppercase(string, nullptr) : CFStringLowercase(string, nullptr);
  std::string result(CFStringGetMaximumSizeForEncoding(CFStringGetLength(string), kCFStringEncodingUTF8) + 1, 0);
  const bool ok = CFStringGetCString(string, result.data(), static_cast<CFIndex>(result.size()), kCFStringEncodingUTF8);
  CFRelease(string);
  if (!ok) return text;
  result.resize(std::strlen(result.c_str()));
  return result;
#else
  auto string = icu::UnicodeString::fromUTF8(text);
  std::string result;
  (upper ? string.toUpper(icu::Locale::getRoot()) : string.toLower(icu::Locale::getRoot())).toUTF8String(result);
  return result;
#endif
}

// RCTAttributedTextUtils.mm and TextTransform.kt. src/driver.js does the same for the text that tests read.
// ponytail: the platforms look up what separates words in Unicode's tables, this knows ASCII and the common punctuation.
std::string transformed(const std::string& text, TextTransform transform) {
  if (transform == TextTransform::Uppercase || transform == TextTransform::Lowercase)
    return cased(text, transform == TextTransform::Uppercase);
  if (transform != TextTransform::Capitalize) return text;
  const auto source = ios ? cased(text, false) : text;
  std::string result;
  bool inWord = false, number = false;
  for (size_t i = 0, next = 0; i < source.size(); i = next) {
    next = i + 1;
    while (next < source.size() && (source[next] & 0xc0) == 0x80) ++next;
    const auto c = source.substr(i, next - i);
    const bool digit = c[0] >= '0' && c[0] <= '9';
    if (ios && (i == 0 || source[i - 1] == ' ')) number = digit; // iOS leaves "3rd" alone
    if (c == "'" || c == "\u2019" || (c == "." && !ios)) { result += c; continue; }
    const bool word = c.size() == 1 ? std::isalpha(static_cast<unsigned char>(c[0])) || (!ios && (digit || c == "_"))
                                    : !(c < "\u00c0" || (c >= "\u2000" && c < "\u2070") || (c >= "\u3000" && c < "\u3040"));
    result += word && !inWord && !number ? cased(c, true) : c;
    inWord = word;
  }
  return result;
}

AttributedString withCase(const AttributedString& text) {
  const auto& fragments = text.getFragments();
  if (std::ranges::none_of(fragments, [](const Fragment& f) { return f.textAttributes.textTransform.has_value(); })) return text;
  AttributedString result;
  for (auto fragment : fragments) {
    if (!fragment.isAttachment()) fragment.string = transformed(fragment.string, fragment.textAttributes.textTransform.value_or(TextTransform::None));
    result.appendFragment(std::move(fragment));
  }
  return result;
}
}  // namespace

TextLayout layoutText(SkCanvas* canvas, const AttributedString& text,
                      const ParagraphAttributes& paragraph,
                      Float maximumWidth) {
  TextLayout result;
  const auto resolved = resolveFontFallback(canvas, withCase(text));
  std::vector<Piece> all;
  for (const auto& fragment : resolved.getFragments())
    split(all, fragment, maximumWidth);
  if (!ios) {
    for (size_t i = 1; i < all.size(); ++i) {
      if (closeMark(all[i - 1].last) && openMark(all[i].first))
        all[i].indent = all[i].shaped.width;
    }
  }
  if (ios) {
    // TextKit inserts an eighth-em between ideographs and Latin letters/digits.
    auto latin = [](SkUnichar c) { return c < 128 && std::isalnum(c); };
    for (size_t i = 1; i < all.size(); ++i) {
      const auto a = all[i - 1].last, b = all[i].first;
      const auto em =
          applyFont(nullptr, all[i].fragment->textAttributes).getSize();
      if (contains(U"、，", a) && latin(b))
        all[i - 1].shaped.width -= .0677f * em;
      if (contains(U"」』", a) && !closeMark(b)) all[i].indent = em / 2;
      if (closeMark(a) && openMark(b)) all[i].indent = -.3326f * em;
      if (openMark(b) && closeMark(a)) all[i].gap = .1674f * em;
      if (contains(U"」』", b) && !closeMark(a)) all[i].gap = -.1674f * em;
      if ((ideographic(a) && !closeMark(a) && latin(b)) ||
          (latin(a) && ideographic(b) && !openMark(b))) {
        all[i].gap = em / 8;
        if (latin(b)) all[i].indent = all[i].gap;
      }
    }
  }

  const auto maxLines = paragraph.maximumNumberOfLines;
  bool wrapped = false;
  auto& size = result.measurement.size;
  for (size_t base = 0; base < all.size();) {
    size_t end = base;
    Float total = 0;
    while (end < all.size() && all[end].first != '\n') {
      total += all[end].shaped.width + all[end].gap;
      ++end;
    }
    if (end > base) total -= trim(all[end - 1]);
    const auto pieces = std::span(all).subspan(base, end - base);
    const auto cuts = total <= maximumWidth
                          ? std::vector<size_t>{pieces.size()}
                          : breaks(pieces, maximumWidth,
                                   !ios && paragraph.textBreakStrategy !=
                                               TextBreakStrategy::Simple);
    bool fallbackSeen = false;
    size_t i = 0;
    do {
      TextLine line;
      const auto stop = pieces.empty() ? 0 : cuts[i];
      const bool truncated =
          maxLines > 0 &&
          static_cast<int>(result.lines.size()) + 1 == maxLines &&
          (stop < pieces.size() || end + 1 < all.size());
      const bool tail =
          truncated && paragraph.ellipsizeMode == EllipsizeMode::Tail;
      const bool last =
          truncated || (stop == pieces.size() && end == all.size());
      const bool pad = paragraph.includeFontPadding;
      const bool simple = !wrapped && last && base == 0 && !truncated &&
                          std::ranges::none_of(pieces, [](const Piece& p) {
                            return hasDefaultEmojiPresentation(p.first);
                          });
      if (stop < pieces.size() && (!ios || maxLines != 1)) wrapped = true;
      // StaticLayout carries fallback metrics into subsequent lines of the
      // span.
      auto add = [&](const Piece& p) {
        line.width += line.width > 0 ? p.gap : p.indent;
        const auto& attr = p.fragment->textAttributes;
        if (p.fragment->isAttachment()) {
          const auto box =
              p.fragment->parentShadowView.layoutMetrics.frame.size;
          result.measurement.attachments.push_back(
              {.frame = {.origin = {line.width, size.height}, .size = box},
               .isClipped = false});
          line.height = std::max(line.height, box.height);
        } else {
          fallbackSeen |= ideographic(p.first);
          metrics(line, attr,
                  ideographic(p.first) ||
                      (fallbackSeen && std::isfinite(attr.lineHeight)),
                  pad && result.lines.empty(), pad && last, simple);
          line.runs.push_back({p.text, attr, line.width, p.shaped.width,
                               line.ascent, p.shaped.blob});
        }
        line.width += p.shaped.width;
      };
      if (tail && !pieces.empty()) {
        auto style = pieces[i].fragment->textAttributes;
        style.fontFamily.clear();
        const auto dots = shape(applyFont(canvas, style), "…", style);
        Float natural = 0;
        for (size_t j = i; j < stop; ++j)
          natural += pieces[j].shaped.width + (j == i ? 0 : pieces[j].gap);
        const auto available = maximumWidth - dots.width;
        for (; i < pieces.size(); ++i) {
          const auto& p = pieces[i];
          if (line.width + p.shaped.width + p.gap <= available) {
            add(p);
            continue;
          }
          Piece prefix = p;
          for (size_t j = 0; j < p.text.size();) {
            j = nextTextUnitEnd(p.text, j);
            auto token = p.text.substr(0, j);
            auto shaped = shape(applyFont(canvas, p.fragment->textAttributes),
                                token, p.fragment->textAttributes);
            if (line.width + p.gap + shaped.width > available) break;
            prefix.text = token;
            prefix.shaped = shaped;
          }
          if (prefix.text != p.text) add(prefix);
          break;
        }
        if (line.runs.empty())
          metrics(line, style, false, pad && result.lines.empty(), pad, simple);
        line.runs.push_back(
            {"…", style, line.width, dots.width, line.ascent, dots.blob});
        line.width += dots.width;
        if (ios && stop && ideographic(pieces[stop - 1].last))
          line.width = natural;
      } else {
        for (; i < stop; ++i) add(pieces[i]);
        if (ios && stop > 0) {
          const auto& lastPiece = pieces[stop - 1];
          line.width -= trim(lastPiece);
        }
        if (stop == pieces.size() && end < all.size()) {
          line.breakAttributes = all[end].fragment->textAttributes;
          if (pieces.empty()) {
            metrics(line, *line.breakAttributes, false,
                    pad && result.lines.empty(), pad && last, simple);
            if (ios) line.ascent = line.height;
          }
        }
      }
      if (!ios && !line.runs.empty()) {
        auto spacing = line.runs.back().attributes.letterSpacing;
        if (std::isfinite(spacing)) line.width -= spacing;
      }
      if (ios) line.width = std::min(maximumWidth, line.width);
      size.width = std::max(size.width, line.width);
      size.height += line.height;
      result.lines.push_back(std::move(line));
      if (truncated) {
        for (size_t j = base + i; j < all.size(); ++j) {
          if (all[j].fragment->isAttachment())
            result.measurement.attachments.push_back(
                {.frame = {}, .isClipped = true});
        }
        base = all.size();
        break;
      }
    } while (i < pieces.size());
    base = std::max(base, end + 1);
  }
  if (wrapped && std::isfinite(maximumWidth))
    size.width =
        ios ? maximumWidth : std::floor(maximumWidth * density) / density;
  size.width = std::ceil(size.width * density - .001f) / density;
  // TextKit includes the next pixel at an integral explicit line height.
  const bool explicitHeight =
      ios && !all.empty() &&
      std::isfinite(all.front().fragment->textAttributes.lineHeight);
  size.height =
      std::ceil(size.height * density + (explicitHeight ? .001f : -.001f)) /
      density;
  return result;
}

static void drawDecorationLine(SkCanvas* canvas, Float x, Float width, Float y,
                               Float thickness, TextDecorationStyle style,
                               SkPaint paint) {
  paint.setStyle(SkPaint::kFill_Style);
  auto bar = [&](Float barY, Float barH) {
    if (style == TextDecorationStyle::Dotted ||
        style == TextDecorationStyle::Dashed) {
      const Float seg =
          style == TextDecorationStyle::Dotted ? barH : barH * 3.0f;
      const Float gap =
          style == TextDecorationStyle::Dotted ? barH : barH * 2.0f;
      for (Float cx = x; cx < x + width; cx += seg + gap) {
        const Float w = std::min(seg, x + width - cx);
        canvas->drawRect(SkRect::MakeXYWH(cx, barY - barH / 2.0f, w, barH),
                         paint);
      }
    } else {
      canvas->drawRect(SkRect::MakeXYWH(x, barY - barH / 2.0f, width, barH),
                       paint);
    }
  };
  if (style == TextDecorationStyle::Double) {
    const Float h = std::max(0.75f, thickness * 0.7f);
    bar(y - h, h);
    bar(y + h, h);
  } else {
    bar(y, thickness);
  }
}

template <typename PaintFor>
static void paintTextDecoration(SkCanvas* canvas, const TextRun& run,
                         const SkFont& font, Float x, Float baseline,
                         SharedColor textColor, PaintFor&& paintFor) {
  const auto lineType = run.attributes.textDecorationLineType.value_or(
      TextDecorationLineType::None);
  if (lineType == TextDecorationLineType::None || run.width <= 0) return;
  SkFontMetrics metrics{};
  font.getMetrics(&metrics);
  const Float thickness =
      (metrics.fFlags & SkFontMetrics::kUnderlineThicknessIsValid_Flag) &&
              metrics.fUnderlineThickness > 0
          ? metrics.fUnderlineThickness
          : std::max(1.0f, font.getSize() / 15.0f);
  const auto color = isColorMeaningful(run.attributes.textDecorationColor)
                         ? run.attributes.textDecorationColor
                         : textColor;
  const auto style =
      run.attributes.textDecorationStyle.value_or(TextDecorationStyle::Solid);
  const SkPaint paint = paintFor(color);
  if (lineType == TextDecorationLineType::Underline ||
      lineType == TextDecorationLineType::UnderlineStrikethrough) {
    // SkFontMetrics::fUnderlinePosition is the top edge of the underline relative to baseline.
    const Float y =
        baseline +
        ((metrics.fFlags & SkFontMetrics::kUnderlinePositionIsValid_Flag)
             ? metrics.fUnderlinePosition + thickness / 2.0f
             : thickness * 1.5f);
    drawDecorationLine(canvas, x, run.width, y, thickness, style, paint);
  }
  if (lineType == TextDecorationLineType::Strikethrough ||
      lineType == TextDecorationLineType::UnderlineStrikethrough) {
    const Float strikeThickness =
        (metrics.fFlags & SkFontMetrics::kStrikeoutThicknessIsValid_Flag) &&
                metrics.fStrikeoutThickness > 0
            ? metrics.fStrikeoutThickness
            : thickness;
    // SkFontMetrics::fStrikeoutPosition is the bottom edge of the strikeout relative to baseline.
    const Float y =
        baseline +
        ((metrics.fFlags & SkFontMetrics::kStrikeoutPositionIsValid_Flag)
             ? metrics.fStrikeoutPosition - strikeThickness / 2.0f
             : (metrics.fXHeight > 0 ? -metrics.fXHeight * 0.5f
                                     : metrics.fAscent * 0.35f));
    drawDecorationLine(canvas, x, run.width, y, strikeThickness, style, paint);
  }
}
