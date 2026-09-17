import { z } from 'zod';
import { asUser } from './db';
import { HttpError } from './security';
import type { Profile } from '../domain';

export const MAX_PROFILE_PHOTO_BYTES = 2 * 1024 * 1024;
const MAX_PROFILE_PHOTO_DIMENSION = 4096;
const MAX_PROFILE_PHOTO_PIXELS = 16_000_000;

type ImageMetadata = {
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  width: number;
  height: number;
};

function dimensionsAreSafe(width: number, height: number) {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_PROFILE_PHOTO_DIMENSION &&
    height <= MAX_PROFILE_PHOTO_DIMENSION &&
    width * height <= MAX_PROFILE_PHOTO_PIXELS
  );
}

function pngMetadata(bytes: Buffer): ImageMetadata | null {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (
    bytes.length < 24 ||
    !bytes.subarray(0, signature.length).equals(signature) ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    return null;
  let offset = 8;
  let hasEnd = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) return null;
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (type === 'IEND') {
      if (length !== 0 || end !== bytes.length) return null;
      hasEnd = true;
      break;
    }
    offset = end;
  }
  if (!hasEnd) return null;
  return {
    contentType: 'image/png',
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

function jpegMetadata(bytes: Buffer): ImageMetadata | null {
  if (
    bytes.length < 12 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[bytes.length - 2] !== 0xff ||
    bytes[bytes.length - 1] !== 0xd9
  )
    return null;
  const startOfFrame = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
    0xcf,
  ]);
  let offset = 2;
  while (offset + 8 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (startOfFrame.has(marker) && length >= 7)
      return {
        contentType: 'image/jpeg',
        height: bytes.readUInt16BE(offset + 3),
        width: bytes.readUInt16BE(offset + 5),
      };
    offset += length;
  }
  return null;
}

function webpMetadata(bytes: Buffer): ImageMetadata | null {
  if (
    bytes.length < 30 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WEBP' ||
    bytes.readUInt32LE(4) + 8 !== bytes.length
  )
    return null;
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X')
    return {
      contentType: 'image/webp',
      width: 1 + bytes.readUIntLE(24, 3),
      height: 1 + bytes.readUIntLE(27, 3),
    };
  if (
    chunk === 'VP8 ' &&
    bytes[23] === 0x9d &&
    bytes[24] === 0x01 &&
    bytes[25] === 0x2a
  )
    return {
      contentType: 'image/webp',
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
    };
  if (chunk === 'VP8L' && bytes[20] === 0x2f)
    return {
      contentType: 'image/webp',
      width: 1 + bytes[21] + ((bytes[22] & 0x3f) << 8),
      height:
        1 + ((bytes[22] & 0xc0) >> 6) + (bytes[23] << 2) + ((bytes[24] & 0x0f) << 10),
    };
  return null;
}

export function inspectProfileImage(bytes: Buffer): ImageMetadata {
  const metadata =
    pngMetadata(bytes) || jpegMetadata(bytes) || webpMetadata(bytes);
  if (!metadata || !dimensionsAreSafe(metadata.width, metadata.height))
    throw new HttpError(
      400,
      'Use uma imagem JPEG, PNG ou WebP válida, com até 4096 × 4096 pixels.',
    );
  return metadata;
}

export async function saveProfilePhoto(user: Profile, input: unknown) {
  if (!(input instanceof File))
    throw new HttpError(400, 'Selecione uma imagem para enviar.');
  if (input.size < 1 || input.size > MAX_PROFILE_PHOTO_BYTES)
    throw new HttpError(400, 'A foto deve ter no máximo 2 MB.');
  const bytes = Buffer.from(await input.arrayBuffer());
  const metadata = inspectProfileImage(bytes);
  if (input.type && input.type !== metadata.contentType)
    throw new HttpError(
      400,
      'O conteúdo da imagem não corresponde ao formato informado.',
    );
  return asUser(user, async (tx) => {
    const saved = (
      await tx.query<{ updated_at: string }>(
        `INSERT INTO profile_photos(
           profile_id,content,content_type,file_size,width,height,updated_at
         ) VALUES($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT(profile_id) DO UPDATE SET
           content=excluded.content,
           content_type=excluded.content_type,
           file_size=excluded.file_size,
           width=excluded.width,
           height=excluded.height,
           updated_at=now()
         RETURNING updated_at`,
        [
          user.id,
          bytes,
          metadata.contentType,
          bytes.length,
          metadata.width,
          metadata.height,
        ],
      )
    ).rows[0];
    return { updated_at: saved.updated_at };
  });
}

export async function removeProfilePhoto(user: Profile) {
  return asUser(user, async (tx) => {
    const removed = await tx.query(
      'DELETE FROM profile_photos WHERE profile_id=$1 RETURNING profile_id',
      [user.id],
    );
    return { removed: removed.rows.length > 0 };
  });
}

export async function profilePhotoResponse(user: Profile, profileId: string) {
  z.uuid().parse(profileId);
  if (user.role !== 'ADMIN' && user.id !== profileId)
    throw new HttpError(403, 'Você não pode acessar a foto de outro usuário.');
  const photo = await asUser(user, async (tx) =>
    (
      await tx.query<{
        content: Uint8Array;
        content_type: string;
      }>(
        'SELECT content,content_type FROM profile_photos WHERE profile_id=$1',
        [profileId],
      )
    ).rows[0],
  );
  if (!photo) throw new HttpError(404, 'Foto de perfil não encontrada.');
  return new Response(new Uint8Array(photo.content), {
    headers: {
      'Content-Type': photo.content_type,
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
