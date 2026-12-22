/**
 * 封面高清 URL 升级：很多源给的是带缩略图参数的小图，
 * 拉到轮播大图/高 DPR 网格就糊。这里只改写有公开文档依据的
 * 通用 CDN 缩略参数（七牛 imageView2、阿里云 OSS x-oss-process、
 * 腾讯云 imageMogr2、imgix 式 w/h、WordPress 尺寸后缀、MangaDex
 * .256/.512 档位），不猜站点私有规则。改写后加载失败时调用方
 * 用原 URL 回退（CachedImage fallbackSrc），不会把封面改没。
 */
export function hiResCover(url: string | undefined, targetWidth: number): string | undefined {
  if (!url || !/^https?:\/\//i.test(url)) return url;
  let out = url;
  // MangaDex：.256/.512 两档缩略图，源常给 .256
  if (targetWidth > 256) {
    out = out.replace(/(\.256)(\.(?:jpg|jpeg|png|webp))(?=$|\?)/i, ".512$2");
  }
  // 七牛 imageView2/2/w/200/h/280、imageView2/1/w/200
  out = out.replace(/(imageView2\/\d+\/w\/)(\d+)/i, (_m, p, w) =>
    Number(w) < targetWidth ? `${p}${targetWidth}` : _m);
  out = out.replace(/(imageView2\/[^?]*?\/h\/)(\d+)/i, (_m, p, h) =>
    Number(h) < targetWidth ? `${p}${Math.round(targetWidth * 1.4)}` : _m);
  // 阿里云 OSS：x-oss-process=image/resize,w_200,h_280
  out = out.replace(/(resize,w_)(\d+)/i, (_m, p, w) =>
    Number(w) < targetWidth ? `${p}${targetWidth}` : _m);
  out = out.replace(/(resize,[^&]*?h_)(\d+)/i, (_m, p, h) =>
    Number(h) < targetWidth ? `${p}${Math.round(targetWidth * 1.4)}` : _m);
  // 腾讯云：imageMogr2/thumbnail/200x280 或 thumbnail/200x
  out = out.replace(/(imageMogr2\/thumbnail\/)(\d+)(x\d*)?/i, (_m, p, w) =>
    Number(w) < targetWidth ? `${p}${targetWidth}x` : _m);
  // WordPress 等尺寸后缀：cover-150x200.jpg -> cover.jpg（原图）
  out = out.replace(/-(\d{2,4})x(\d{2,4})(\.(?:jpg|jpeg|png|webp))(?=$|\?)/i,
    (m, w, _h, ext) => (Number(w) < targetWidth ? ext : m));
  // imgix/通用查询参数：?w=200&h=280（仅当值明显小于目标时抬高，
  // 带签名参数的 URL 不动，避免签名失效）
  if (!/[?&](sign|signature|token|expires|auth_key)=/i.test(out)) {
    out = out.replace(/([?&]w=)(\d+)/i, (_m, p, w) =>
      Number(w) < targetWidth ? `${p}${targetWidth}` : _m);
    out = out.replace(/([?&]width=)(\d+)/i, (_m, p, w) =>
      Number(w) < targetWidth ? `${p}${targetWidth}` : _m);
  }
  return out;
}
