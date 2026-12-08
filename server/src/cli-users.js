// Administración de usuarios desde el servidor:  docker compose exec app node server/src/cli-users.js <comando> ...
//   add <usuario> [viewer|admin] [contraseña]   crea el usuario; sin contraseña genera una y la muestra una sola vez
//   passwd <usuario> [contraseña]               cambia la contraseña
//   reset-2fa <usuario>                         genera un secreto TOTP nuevo (pierde el teléfono)
//   role <usuario> <viewer|admin> | disable <usuario> | enable <usuario> | list
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLES, authConfig, generatePassword, generateSecret, hashPassword, otpauthUri, passwordProblem } from './auth.js';
import { openUsers } from './users-store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../..', process.env.DASHBOARD_ENV_FILE || '.env') });
const [command, rawName, ...rest] = process.argv.slice(2);
const username = (rawName || '').trim().toLowerCase();
const fail = message => { console.error('Error: ' + message); process.exitCode = 1; };
const issuer = authConfig({ ...process.env, AUTH_ENABLED: 'false' }).issuer;
const show2fa = (user, secret) => console.log(`\nSecreto 2FA (clave manual en Google/Microsoft Authenticator, tipo "basado en tiempo"):\n  ${secret}\nURI otpauth:\n  ${otpauthUri(issuer, user, secret)}\n`);

if (!command) fail('Indique un comando: add, passwd, reset-2fa, role, disable, enable, list.');
else {
  const store = await openUsers(process.env);
  try {
    if (command === 'list') {
      for (const u of await store.list()) console.log(`${u.username.padEnd(24)} ${u.role.padEnd(7)} ${u.active ? 'activo' : 'DESACTIVADO'}  último acceso: ${u.lastLogin ? new Date(u.lastLogin).toISOString() : 'nunca'}`);
    } else if (!/^[a-z0-9._-]{3,64}$/.test(username)) fail('Usuario no válido (3 a 64 caracteres: letras, números, punto, guion).');
    else {
      const user = await store.get(username);
      if (command === 'add') {
        const role = ROLES.includes(rest[0]) ? rest[0] : 'viewer', given = ROLES.includes(rest[0]) ? rest[1] : rest[0];
        const password = given || generatePassword(), problem = passwordProblem(password);
        if (user) fail('El usuario ya existe.');
        else if (problem) fail(problem);
        else {
          const totpSecret = generateSecret();
          await store.create({ username, passwordHash: await hashPassword(password), role, totpSecret });
          console.log(`Usuario ${username} creado (${role}).${given ? '' : '\nContraseña inicial (se muestra una sola vez): ' + password}`); show2fa(username, totpSecret);
        }
      } else if (!user) fail('El usuario no existe.');
      else if (command === 'passwd') {
        const password = rest[0] || generatePassword(), problem = passwordProblem(password);
        if (problem) fail(problem);
        else { await store.update(username, { passwordHash: await hashPassword(password) }); console.log('Contraseña actualizada.' + (rest[0] ? '' : ' Nueva (se muestra una sola vez): ' + password)); }
      } else if (command === 'reset-2fa') { const secret = generateSecret(); await store.update(username, { totpSecret: secret, lastStep: 0 }); console.log('Secreto 2FA reiniciado.'); show2fa(username, secret); }
      else if (command === 'role') { if (!ROLES.includes(rest[0])) fail('Rol: viewer o admin.'); else { await store.update(username, { role: rest[0] }); console.log('Rol actualizado.'); } }
      else if (command === 'disable' || command === 'enable') { await store.update(username, { active: command === 'enable' }); console.log(command === 'enable' ? 'Usuario activado.' : 'Usuario desactivado (su sesión deja de ser válida).'); }
      else fail('Comando desconocido: ' + command);
    }
  } catch (error) { fail(error.message); } finally { await store.close(); }
}
