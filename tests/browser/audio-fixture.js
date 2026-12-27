/// A tone in one of the replay formats: raw 16 kHz PCM, or 48 kHz WAV.
export function audio(format = "pcm_s16le", durationMs = 100) {
  const rate = format === "pcm_s16le" ? 16000 : 48000;
  const pcm = Buffer.alloc((rate * 2 * durationMs) / 1000);
  for (let i = 0; i < pcm.length / 2; i++)
    pcm.writeInt16LE(Math.round(6000 * Math.sin(i / 8)), i * 2);
  if (format === "pcm_s16le") return pcm;
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
