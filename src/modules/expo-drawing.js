// Expo visual views: expo-image, expo-symbols, expo-linear-gradient, expo-blur, expo-glass-effect.
(() => {
  const p = globalThis.__petasos, {view, views, draws, box} = p;
  const {sourceOf, bind: image} = p.image;
  const size = f => { const {width, height} = view.rect(f); return {width, height, rect: [0, 0, width, height]}; };

  // ponytail: expo-image shows an image at once instead of fading it in, and ignores `placeholder` and `contentPosition`.
  const EXPO_IMAGE = 'ViewManagerAdapter_ExpoImage';
  // Provide directEventTypes so Fabric dispatches onLoadStart / onLoad / onError to ExpoImage
  // (ExpoImage.tsx synthesizes onLoadEnd from onLoad and onError, so native does not emit onLoadEnd).
  (p.viewConfigs ??= Object.create(null)).ExpoImage = () => ({
    validAttributes: {
      source: true, placeholder: true, contentFit: true, contentPosition: true,
      placeholderContentFit: true, tintColor: true, blurRadius: true, transition: true,
      priority: true, cachePolicy: true, recyclingKey: true, allowDownscaling: true,
      autoplay: true, decodeFormat: true, enableLiveTextInteraction: true,
      accessible: true, accessibilityLabel: true,
      onLoadStart: true, onLoad: true, onError: true, onProgress: true, onDisplay: true,
    },
    directEventTypes: {
      topLoadStart: {registrationName: 'onLoadStart'},
      topLoad: {registrationName: 'onLoad'},
      topError: {registrationName: 'onError'},
      topProgress: {registrationName: 'onProgress'},
      topDisplay: {registrationName: 'onDisplay'},
    },
  });
  views[EXPO_IMAGE] = f => {
    const source = sourceOf(view.props(f).source);
    return image(f, source, (type, found, now = f) => view.emit(now, type,
      type === 'load' ? {cacheType: 'none', source: {url: source.uri, ...found, mediaType: null, isAnimated: false}} : type === 'error' ? {error: 'the image could not be loaded'} : {}));
  };
  draws[EXPO_IMAGE] = f => {
    const {source, contentFit = 'cover', tintColor, blurRadius} = view.props(f), uri = sourceOf(source)?.uri;
    if (!uri) return null;
    const {width, height, rect} = size(f), symbol = uri.startsWith('sf:');
    return [{image: symbol ? `${uri}:${Math.min(width, height)}:0` : uri, rect, fit: contentFit, ...(tintColor != null && {tint: tintColor}), ...(blurRadius > 0 && {blur: blurRadius})}];
  };

  // expo-symbols. UIKit's font weights; a symbol without a tint has the system blue.
  // ponytail: one color for every `type`, no `scale`, no effects, and the `resizeMode`s that only place a symbol fit it instead.
  const WEIGHTS = {ultraLight: -0.8, thin: -0.6, light: -0.4, medium: 0.23, semibold: 0.3, bold: 0.4, heavy: 0.56, black: 0.62};
  draws.ViewManagerAdapter_SymbolModule = f => {
    const {name, weight, tint, resizeMode} = view.props(f), {width, height, rect} = size(f);
    return name ? [{image: `sf:${name}:${Math.min(width, height)}:${WEIGHTS[weight] ?? 0}`, rect, fit: {scaleToFill: 'fill', scaleAspectFill: 'cover'}[resizeMode] ?? 'contain', tint: tint ?? 0xff0088ff}] : null;
  };

  // --- expo-linear-gradient and expo-blur ---
  draws.ViewManagerAdapter_ExpoLinearGradient = f => {
    const {colors, locations, startPoint = [0.5, 0], endPoint = [0.5, 1]} = view.props(f), {width, height, rect} = size(f);
    return [{gradient: colors, ...(locations && {stops: locations}), line: [startPoint[0] * width, startPoint[1] * height, endPoint[0] * width, endPoint[1] * height], rect}];
  };

  // ponytail: one tint for each family of UIKit materials. They were not measured on a device.
  draws.ViewManagerAdapter_ExpoBlur = draws.ViewManagerAdapter_ExpoBlur_ExpoBlurView = f => {
    const {tint = 'default', intensity = 50} = view.props(f), {width, height} = size(f);
    return [{path: box(0, 0, width, height), backdrop: intensity / 4, fill: /dark/i.test(tint) ? 0xbf191919 : 0x99f5f5f5, fillOpacity: intensity / 100}];
  };

  // Only the material behind the children is missing.
  p.plain.add('ViewManagerAdapter_ExpoGlassEffect_GlassView').add('ViewManagerAdapter_ExpoGlassEffect_GlassContainer');
})();
