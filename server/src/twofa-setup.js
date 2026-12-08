// Guía de alta del doble factor: QR (compatible con Microsoft Authenticator, Google Authenticator y Oracle Mobile Authenticator) + clave manual de respaldo.
import QRCode from 'qrcode';
import { otpauthUri } from './auth.js';

export async function setupGuide(username, secret, issuer) {
  const uri = otpauthUri(issuer, username, secret);
  const qr = await QRCode.toString(uri, { type: 'terminal', small: true, errorCorrectionLevel: 'M' });
  return `
=== Registro del doble factor para "${username}" ===

Escanee este código QR con UNA de estas aplicaciones (todas usan el mismo QR):

${qr}
  • Microsoft Authenticator: "+" → Otra cuenta (Google, Facebook, etc.) → escanear el QR.
  • Google Authenticator:    "+" → Escanear código QR.
  • Oracle Mobile Authenticator: "Agregar cuenta" → Escanear código QR (cuenta de terceros / TOTP).

Si el QR no se ve bien en la terminal (use una ventana más grande o una fuente que soporte bloques),
elija "Introducir clave manualmente" en la aplicación, tipo "basado en tiempo", con esta clave:

  ${secret}

Se muestra una sola vez. Si se pierde: cli-users.js reset-2fa ${username}
`;
}
