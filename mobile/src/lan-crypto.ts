import {
  AESEncryptionKey,
  AESSealedData,
  aesDecryptAsync,
  aesEncryptAsync,
  getRandomValues,
} from 'expo-crypto'
import { fetch } from 'expo/fetch'
import type { LanCrypto } from './lan'

// Use the native streaming transport. React Native's XMLHttpRequest-based fetch can follow redirects.
export const expoLanCrypto: LanCrypto = {
  fetch,
  random: (size) => getRandomValues(new Uint8Array(size)),
  async seal(secret, iv, plaintext, additionalData) {
    const key = await AESEncryptionKey.import(secret, 'hex')
    const sealed = await aesEncryptAsync(plaintext, key, {
      nonce: { bytes: iv },
      tagLength: 16,
      additionalData,
    })
    return sealed.combined()
  },
  async open(secret, packet, additionalData) {
    const key = await AESEncryptionKey.import(secret, 'hex')
    const sealed = AESSealedData.fromCombined(packet, { ivLength: 12, tagLength: 16 })
    return aesDecryptAsync(sealed, key, { output: 'bytes', additionalData })
  },
}
