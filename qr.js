import qrcode from './vendor/qrcode.mjs';
export function qrImage(url) {
  const qr = qrcode(0, 'M');
  qr.addData(url, 'Byte');
  qr.make();
  return qr.createDataURL(5, 20);
}
