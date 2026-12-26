// Intl.NumberFormat and formatToParts for Hermes with ICU, which only has stand-ins for them. Follows Hermes' own code
// for Android, NumberFormat.java and PlatformNumberFormatterICU.java, which uses the same ICU classes.
// The React Native build puts this at the end of Hermes' PlatformIntlICU.cpp, see native/fantom.patch.
} // namespace platform_intl
} // namespace hermes
#include <unicode/compactdecimalformat.h>
#include <unicode/datefmt.h>
#include <unicode/dcfmtsym.h>
#include <unicode/decimfmt.h>
#include <unicode/fpositer.h>
#include <unicode/measfmt.h>
#include <unicode/measunit.h>
#include <unicode/measure.h>
#include <unicode/numsys.h>
#include <unicode/uchar.h>
#include <unicode/ucurr.h>
namespace hermes {
namespace platform_intl {
namespace {
std::u16string utf16(const UnicodeString &s) {
  return {s.getBuffer(), static_cast<size_t>(s.length())};
}

// Splits `text` where the innermost of its fields changes.
template <typename Name>
std::vector<Part> split(const std::u16string &text, FieldPositionIterator &fields, const Name &name) {
  std::vector<int> owner(text.size(), -1), size(text.size(), INT_MAX);
  FieldPosition at;
  std::vector<std::u16string> names;
  while (fields.next(at)) {
    const int length = at.getEndIndex() - at.getBeginIndex();
    names.push_back(name(at.getField(), text.substr(at.getBeginIndex(), length)));
    for (int i = at.getBeginIndex(); i < at.getEndIndex(); i++)
      if (length < size[i]) {
        size[i] = length;
        owner[i] = static_cast<int>(names.size()) - 1;
      }
  }
  // A group separator cuts the integer it belongs to into parts of the same field.
  std::vector<Part> parts;
  for (size_t from = 0, to = 0; from < text.size(); from = to) {
    while (to < text.size() && owner[to] == owner[from]) to++;
    parts.push_back({{u"type", owner[from] < 0 ? u"literal" : names[owner[from]]}, {u"value", text.substr(from, to - from)}});
  }
  return parts;
}

struct NumberFormatICU : NumberFormat {
  Options resolved;
  std::unique_ptr<icu::NumberFormat> numbers;
  std::unique_ptr<MeasureFormat> measures;
  std::unique_ptr<MeasureUnit> unit;

  UnicodeString text(double n, FieldPositionIterator *fields) {
    if (std::isnan(n)) n = std::numeric_limits<double>::quiet_NaN(); // without a sign, which ICU would show
    UErrorCode status = U_ZERO_ERROR;
    UnicodeString out;
    if (measures) {
      FieldPosition ignored;
      measures->format(Formattable(new Measure(Formattable(n), new MeasureUnit(*unit), status)), out, ignored, status);
    } else {
      numbers->format(n, out, fields, status);
    }
    return out;
  }
};

const char *const kUnits[] = {
    "acre", "bit", "byte", "celsius", "centimeter", "day", "degree", "fahrenheit", "fluid-ounce", "foot", "gallon",
    "gigabit", "gigabyte", "gram", "hectare", "hour", "inch", "kilobit", "kilobyte", "kilogram", "kilometer", "liter",
    "megabit", "megabyte", "meter", "mile", "mile-scandinavian", "milliliter", "millimeter", "millisecond", "minute",
    "month", "ounce", "percent", "petabyte", "pound", "second", "stone", "terabit", "terabyte", "week", "yard", "year"};

bool isUnit(const std::string &unit) {
  const auto simple = [](const std::string &name) {
    return std::find(std::begin(kUnits), std::end(kUnits), name) != std::end(kUnits);
  };
  const auto per = unit.find("-per-");
  return simple(unit) || (per != std::string::npos && simple(unit.substr(0, per)) && simple(unit.substr(per + 5)));
}

std::unique_ptr<MeasureUnit> findUnit(const std::string &name) {
  UErrorCode status = U_ZERO_ERROR;
  std::vector<MeasureUnit> all(MeasureUnit::getAvailable(nullptr, 0, status));
  status = U_ZERO_ERROR;
  MeasureUnit::getAvailable(all.data(), static_cast<int32_t>(all.size()), status);
  for (const auto &unit : all)
    if (name == unit.getSubtype() || unit.getType() + ("-" + name) == unit.getSubtype()) return std::make_unique<MeasureUnit>(unit);
  return nullptr;
}
} // namespace

NumberFormat::NumberFormat() = default;
NumberFormat::~NumberFormat() = default;

vm::CallResult<std::vector<std::u16string>> NumberFormat::supportedLocalesOf(
    vm::Runtime &runtime,
    const std::vector<std::u16string> &locales,
    const Options &options) noexcept {
  return impl_icu::supportedLocales(runtime, locales, options);
}

vm::CallResult<std::unique_ptr<NumberFormat>> NumberFormat::create(
    vm::Runtime &runtime,
    const std::vector<std::u16string> &locales,
    const Options &options) noexcept {
  auto result = std::make_unique<NumberFormatICU>();
  auto &resolved = result->resolved;
  bool failed = false;
  // Reads an option once, and only the first wrong one raises.
  const auto string = [&](const char16_t *name, llvh::ArrayRef<const char16_t *> values, std::optional<std::u16string_view> other) {
    if (failed) return std::u16string();
    auto value = impl_icu::getStringOption(runtime, options, name, values, other);
    if (value == vm::ExecutionStatus::EXCEPTION) {
      failed = true;
      return std::u16string();
    }
    return value->value_or(u"");
  };
  const auto digits = [&](const char16_t *name, int low, int high, int other) {
    if (failed) return other;
    auto value = impl_icu::getNumberOption(runtime, options, name, low, high, other);
    if (value == vm::ExecutionStatus::EXCEPTION) {
      failed = true;
      return other;
    }
    return static_cast<int>(**value);
  };
  const auto has = [&](const char16_t *name) { return options.count(name) != 0; };
  const auto put = [&](const char16_t *name, const std::u16string &value) { resolved.emplace(name, Option(value)); };
  const auto putNumber = [&](const char16_t *name, int value) { resolved.emplace(name, Option(static_cast<double>(value))); };

  auto requested = impl_icu::LocaleBCP47Object::canonicalizeLocaleList(runtime, locales);
  if (requested == vm::ExecutionStatus::EXCEPTION) return vm::ExecutionStatus::EXCEPTION;
  Options wanted;
  wanted.emplace(u"localeMatcher", Option(string(u"localeMatcher", {u"lookup", u"best fit"}, u"best fit")));
  const auto system = string(u"numberingSystem", {}, {});
  if (failed) return vm::ExecutionStatus::EXCEPTION;
  if (has(u"numberingSystem")) {
    if (!isUnicodeExtensionType(system)) return runtime.raiseRangeError("Invalid numbering system !");
    wanted.emplace(u"nu", Option(system));
  }
  static constexpr std::u16string_view keys[] = {u"nu"};
  auto r = impl_icu::resolveLocale(*requested, wanted, keys, [](auto, auto type, auto) {
    UErrorCode status = U_ZERO_ERROR;
    std::unique_ptr<NumberingSystem> found(NumberingSystem::createInstanceByName(impl_icu::toUTF8ASCII(type).c_str(), status));
    return U_SUCCESS(status) && found;
  });
  const auto localeId = r.localeBcp47Object.getCanonicalizedLocaleId();
  UErrorCode status = U_ZERO_ERROR;
  auto locale = Locale::forLanguageTag(impl_icu::toUTF8ASCII(localeId), status);
  if (const auto nu = r.resolvedOpts.find(u"nu"); nu != r.resolvedOpts.end() && nu->second.isString() && !nu->second.getString().empty())
    locale.setUnicodeKeywordValue("nu", impl_icu::toUTF8ASCII(nu->second.getString()), status);
  std::unique_ptr<NumberingSystem> numbering(NumberingSystem::createInstance(locale, status));
  if (U_FAILURE(status)) return runtime.raiseRangeError("Invalid locale !");
  put(u"locale", localeId);
  put(u"numberingSystem", impl_icu::toUTF16ASCII(numbering->getName()));

  const auto style = string(u"style", {u"decimal", u"percent", u"currency", u"unit"}, u"decimal");
  auto currency = string(u"currency", {}, {});
  if (!failed && has(u"currency")) {
    for (auto &c : currency) if (c >= 'a' && c <= 'z') c -= 'a' - 'A';
    if (currency.size() != 3 || std::any_of(currency.begin(), currency.end(), [](char16_t c) { return c < 'A' || c > 'Z'; }))
      return runtime.raiseRangeError("Malformed currency code !");
  }
  const auto currencyDisplay = string(u"currencyDisplay", {u"symbol", u"narrowSymbol", u"code", u"name"}, u"symbol");
  const auto currencySign = string(u"currencySign", {u"accounting", u"standard"}, u"standard");
  const auto unit = string(u"unit", {}, {});
  if (!failed && has(u"unit") && !isUnit(impl_icu::toUTF8ASCII(unit))) return runtime.raiseRangeError("Malformed unit identifier !");
  const auto unitDisplay = string(u"unitDisplay", {u"long", u"short", u"narrow"}, u"short");
  const auto notation = string(u"notation", {u"standard", u"scientific", u"engineering", u"compact"}, u"standard");
  const bool money = style == u"currency", compact = notation == u"compact";
  put(u"style", style);
  if (money) {
    put(u"currency", currency);
    put(u"currencyDisplay", currencyDisplay);
    put(u"currencySign", currencySign);
  } else if (style == u"unit") {
    put(u"unit", unit);
    put(u"unitDisplay", unitDisplay);
  }

  // The digits, -1 where ICU keeps its own.
  int leastFraction = -1, mostFraction = -1, leastSignificant = -1, mostSignificant = -1;
  const int integers = digits(u"minimumIntegerDigits", 1, 21, 1);
  const int least = money ? ucurr_getDefaultFractionDigits(currency.c_str(), &status) : 0;
  const int most = money ? least : style == u"percent" ? 0 : 3;
  if (has(u"minimumSignificantDigits") || has(u"maximumSignificantDigits")) {
    leastSignificant = digits(u"minimumSignificantDigits", 1, 21, 1);
    mostSignificant = digits(u"maximumSignificantDigits", leastSignificant, 21, 21);
    putNumber(u"minimumSignificantDigits", leastSignificant);
    putNumber(u"maximumSignificantDigits", mostSignificant);
  } else if (has(u"minimumFractionDigits") || has(u"maximumFractionDigits")) {
    leastFraction = digits(u"minimumFractionDigits", 0, 20, -1);
    mostFraction = digits(u"maximumFractionDigits", 0, 20, -1);
    if (leastFraction < 0) leastFraction = std::min(least, mostFraction);
    if (mostFraction < 0) mostFraction = std::max(most, leastFraction);
    if (!failed && leastFraction > mostFraction)
      return runtime.raiseRangeError("minimumFractionDigits is greater than maximumFractionDigits");
  } else if (notation == u"engineering") {
    mostFraction = 5;
  } else if (!compact) {
    leastFraction = least;
    mostFraction = most;
  }
  putNumber(u"minimumIntegerDigits", integers);
  if (leastFraction >= 0) putNumber(u"minimumFractionDigits", leastFraction);
  if (mostFraction >= 0) putNumber(u"maximumFractionDigits", mostFraction);
  const auto compactDisplay = string(u"compactDisplay", {u"short", u"long"}, u"short");
  const bool grouping = *impl_icu::getBoolOption(options, u"useGrouping", true);
  const auto sign = string(u"signDisplay", {u"auto", u"never", u"always", u"exceptZero"}, u"auto");
  if (failed) return vm::ExecutionStatus::EXCEPTION;
  resolved.emplace(u"useGrouping", Option(grouping));
  put(u"notation", notation);
  if (compact) put(u"compactDisplay", compactDisplay);
  put(u"signDisplay", sign);

  auto &numbers = result->numbers;
  if (compact && (style == u"decimal" || style == u"unit")) {
    numbers.reset(CompactDecimalFormat::createInstance(locale, compactDisplay == u"short" ? UNUM_SHORT : UNUM_LONG, status));
  } else {
    const auto kind = money ? (currencySign == u"accounting" ? UNUM_CURRENCY_ACCOUNTING : UNUM_CURRENCY)
        : style == u"percent" ? UNUM_PERCENT
        : notation == u"scientific" || notation == u"engineering" ? UNUM_SCIENTIFIC
        : UNUM_DECIMAL;
    numbers.reset(icu::NumberFormat::createInstance(locale, kind, status));
  }
  if (U_FAILURE(status)) return runtime.raiseRangeError("Unknown number format !");
  if (notation == u"engineering") numbers->setMaximumIntegerDigits(3);
  numbers->setRoundingMode(icu::NumberFormat::kRoundHalfUp);
  // Hermes is built without the type information a dynamic_cast needs. A number spelled in words is the only other kind.
  const auto id = numbers->getDynamicClassID();
  auto *decimal = id == DecimalFormat::getStaticClassID() || id == CompactDecimalFormat::getStaticClassID()
      ? static_cast<DecimalFormat *>(numbers.get()) : nullptr;
  if (money) {
    numbers->setCurrency(currency.c_str(), status);
    UnicodeString symbol(currency.c_str());
    if (currencyDisplay != u"code") {
      int32_t length = 0;
      const auto *name = ucurr_getName(currency.c_str(), locale.getName(),
          currencyDisplay == u"name" ? UCURR_LONG_NAME : UCURR_SYMBOL_NAME, nullptr, &length, &status);
      symbol = UnicodeString(name, length);
    }
    if (decimal) {
      auto symbols = *decimal->getDecimalFormatSymbols();
      symbols.setSymbol(DecimalFormatSymbols::kCurrencySymbol, symbol);
      decimal->setDecimalFormatSymbols(symbols);
    }
  }
  numbers->setGroupingUsed(grouping);
  numbers->setMinimumIntegerDigits(integers);
  if (leastSignificant >= 0) {
    if (decimal) {
      decimal->setMinimumSignificantDigits(leastSignificant);
      decimal->setMaximumSignificantDigits(mostSignificant);
      decimal->setSignificantDigitsUsed(true);
    }
  } else if (leastFraction >= 0 || mostFraction >= 0) {
    if (leastFraction >= 0) numbers->setMinimumFractionDigits(leastFraction);
    if (mostFraction >= 0) numbers->setMaximumFractionDigits(mostFraction);
    if (decimal) decimal->setSignificantDigitsUsed(false);
  }
  // As on Android, "never" still shows a minus.
  if (decimal && sign != u"auto") decimal->setSignAlwaysShown(sign != u"never");
  if (style == u"unit") {
    result->unit = findUnit(impl_icu::toUTF8ASCII(unit));
    if (!result->unit) return runtime.raiseRangeError(vm::TwineChar16("Unknown unit: ") + vm::TwineChar16(unit.c_str()));
    result->measures = std::make_unique<MeasureFormat>(locale,
        unitDisplay == u"long" ? UMEASFMT_WIDTH_WIDE : unitDisplay == u"narrow" ? UMEASFMT_WIDTH_NARROW : UMEASFMT_WIDTH_SHORT,
        numbers->clone(), status);
  }
  if (U_FAILURE(status)) return runtime.raiseRangeError("Unknown number format !");
  return std::unique_ptr<NumberFormat>(std::move(result));
}

Options NumberFormat::resolvedOptions() noexcept {
  return static_cast<NumberFormatICU *>(this)->resolved;
}

std::u16string NumberFormat::format(double number) noexcept {
  return utf16(static_cast<NumberFormatICU *>(this)->text(number, nullptr));
}

std::vector<Part> NumberFormat::formatToParts(double number) noexcept {
  FieldPositionIterator fields;
  const auto text = utf16(static_cast<NumberFormatICU *>(this)->text(number, &fields));
  return split(text, fields, [&](int field, const std::u16string &) -> std::u16string {
    switch (field) {
      case UNUM_INTEGER_FIELD: return std::isnan(number) ? u"nan" : std::isinf(number) ? u"infinity" : u"integer";
      case UNUM_FRACTION_FIELD: return u"fraction";
      case UNUM_DECIMAL_SEPARATOR_FIELD: return u"decimal";
      case UNUM_EXPONENT_SYMBOL_FIELD: return u"exponentSeparator";
      case UNUM_EXPONENT_SIGN_FIELD: return u"exponentMinusSign";
      case UNUM_EXPONENT_FIELD: return u"exponentInteger";
      case UNUM_GROUPING_SEPARATOR_FIELD: return u"group";
      case UNUM_CURRENCY_FIELD: return u"currency";
      case UNUM_PERCENT_FIELD: return u"percentSign";
      case UNUM_PERMILL_FIELD: return u"permilleSign";
      case UNUM_SIGN_FIELD: return number >= 0 ? u"plusSign" : u"minusSign";
      case UNUM_COMPACT_FIELD: return u"compact";
      default: return u"literal";
    }
  });
}

std::vector<Part> DateTimeFormat::formatToParts(double jsTimeValue) noexcept {
  UErrorCode status = U_ZERO_ERROR;
  UnicodeString out;
  FieldPositionIterator fields;
  reinterpret_cast<DateFormat *>(static_cast<DateTimeFormatICU *>(this)->dateTimeFormatter_)->format(jsTimeValue, out, &fields, status);
  return split(utf16(out), fields, [](int field, const std::u16string &value) -> std::u16string {
    switch (field) {
      case UDAT_DAY_OF_WEEK_FIELD: case UDAT_STANDALONE_DAY_FIELD: case UDAT_DOW_LOCAL_FIELD: return u"weekday";
      case UDAT_ERA_FIELD: return u"era";
      case UDAT_YEAR_FIELD: case UDAT_YEAR_NAME_FIELD:
        return std::all_of(value.begin(), value.end(), [](char16_t c) { return u_isdigit(c); }) ? u"year" : u"yearName";
      case UDAT_MONTH_FIELD: case UDAT_STANDALONE_MONTH_FIELD: return u"month";
      case UDAT_DATE_FIELD: return u"day";
      case UDAT_HOUR0_FIELD: case UDAT_HOUR1_FIELD: case UDAT_HOUR_OF_DAY0_FIELD: case UDAT_HOUR_OF_DAY1_FIELD: return u"hour";
      case UDAT_MINUTE_FIELD: return u"minute";
      case UDAT_SECOND_FIELD: return u"second";
      case UDAT_AM_PM_FIELD: return u"dayPeriod";
      case UDAT_TIMEZONE_FIELD: case UDAT_TIMEZONE_RFC_FIELD: case UDAT_TIMEZONE_GENERIC_FIELD: case UDAT_TIMEZONE_SPECIAL_FIELD:
      case UDAT_TIMEZONE_LOCALIZED_GMT_OFFSET_FIELD: case UDAT_TIMEZONE_ISO_FIELD: case UDAT_TIMEZONE_ISO_LOCAL_FIELD:
        return u"timeZoneName";
      case UDAT_RELATED_YEAR_FIELD: return u"relatedYear";
      default: return u"literal";
    }
  });
}

} // namespace platform_intl
} // namespace hermes
