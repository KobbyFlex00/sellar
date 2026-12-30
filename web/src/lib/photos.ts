import { api, fetchBytes, photoPath } from "./api";
import { toHex } from "./hash";

const LONGEST_SIDE = 1400;
const MAX_BYTES = 900_000; // the server refuses anything over 1 MB

/**
 * Redraw a photo smaller, as a JPEG. This keeps uploads quick on mobile data,
 * and leaves behind hidden details such as where the photo was taken.
 */
async function shrink(file: Blob): Promise<Blob> {
  const image = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => {
    throw new Error("That file isn't a photo we can read. Try a JPEG or PNG.");
  });
  const scale = Math.min(1, LONGEST_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const pen = canvas.getContext("2d")!;
  pen.fillStyle = "#fff"; // JPEG has no transparency
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  for (const quality of [0.82, 0.6, 0.35]) {
    const made = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
    if (made && made.size <= MAX_BYTES) return made;
  }
  throw new Error("That photo is too large. Try a different one.");
}

/** Returns the photo's hash, which is also its name. */
export async function uploadPhoto(file: Blob): Promise<string> {
  return (await api<{ hash: string }>("/photos", "POST", await shrink(file))).hash;
}

/** Fetch a photo and check it is the exact one its hash describes. */
export async function loadPhoto(hash: string, orderId?: number): Promise<Blob> {
  const bytes = await fetchBytes(photoPath(hash, orderId));
  if (toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))) !== hash) {
    throw new Error("This photo has been changed since it was added.");
  }
  return new Blob([bytes], { type: "image/jpeg" });
}
