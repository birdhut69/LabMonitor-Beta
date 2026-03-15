/**
 * Encryption Utilities Tests
 */

const encryption = require('../../utils/encryption');

describe('Encryption Utilities', () => {
  describe('encrypt/decrypt', () => {
    it('should encrypt and decrypt text correctly', () => {
      const plaintext = 'sensitive data 123';
      
      const encrypted = encryption.encrypt(plaintext);
      expect(encrypted).toBeDefined();
      expect(encrypted).not.toBe(plaintext);
      expect(encrypted.length).toBeGreaterThan(0);
      
      const decrypted = encryption.decrypt(encrypted);
      expect(decrypted).toBe(plaintext);
    });
    
    it('should handle empty strings', () => {
      const result = encryption.encrypt('');
      expect(result).toBe('');
      
      const decrypted = encryption.decrypt('');
      expect(decrypted).toBe('');
    });
    
    it('should handle null values', () => {
      expect(encryption.encrypt(null)).toBeNull();
      expect(encryption.decrypt(null)).toBeNull();
    });
    
    it('should produce different ciphertext for same plaintext', () => {
      const plaintext = 'test data';
      
      const encrypted1 = encryption.encrypt(plaintext);
      const encrypted2 = encryption.encrypt(plaintext);
      
      // Should be different due to random IV
      expect(encrypted1).not.toBe(encrypted2);
      
      // But both should decrypt to same plaintext
      expect(encryption.decrypt(encrypted1)).toBe(plaintext);
      expect(encryption.decrypt(encrypted2)).toBe(plaintext);
    });
    
    it('should throw error for tampered ciphertext', () => {
      const plaintext = 'important data';
      const encrypted = encryption.encrypt(plaintext);
      
      // Tamper with the encrypted data
      const tampered = encrypted.slice(0, -5) + 'XXXXX';
      
      expect(() => {
        encryption.decrypt(tampered);
      }).toThrow();
    });
  });
  
  describe('encryptFields/decryptFields', () => {
    it('should encrypt specified fields in object', () => {
      const obj = {
        name: 'John Doe',
        password: 'secret123',
        apiKey: 'key-abc-123',
        public: 'visible'
      };
      
      const encrypted = encryption.encryptFields(obj, ['password', 'apiKey']);
      
      expect(encrypted.name).toBe('John Doe');
      expect(encrypted.public).toBe('visible');
      expect(encrypted.password).not.toBe('secret123');
      expect(encrypted.apiKey).not.toBe('key-abc-123');
    });
    
    it('should decrypt specified fields in object', () => {
      const obj = {
        name: 'Jane Smith',
        token: 'token-xyz-789',
        email: 'jane@example.com'
      };
      
      const encrypted = encryption.encryptFields(obj, ['token']);
      const decrypted = encryption.decryptFields(encrypted, ['token']);
      
      expect(decrypted.token).toBe('token-xyz-789');
      expect(decrypted.name).toBe('Jane Smith');
      expect(decrypted.email).toBe('jane@example.com');
    });
    
    it('should handle missing fields gracefully', () => {
      const obj = { name: 'Test' };
      
      const encrypted = encryption.encryptFields(obj, ['password', 'apiKey']);
      expect(encrypted).toEqual(obj);
      
      const decrypted = encryption.decryptFields(obj, ['password']);
      expect(decrypted).toEqual(obj);
    });
  });
  
  describe('hash', () => {
    it('should generate consistent hash for same input', () => {
      const value = 'test value';
      
      const hash1 = encryption.hash(value);
      const hash2 = encryption.hash(value);
      
      expect(hash1).toBe(hash2);
      expect(hash1.length).toBe(64); // SHA-256 hex length
    });
    
    it('should generate different hashes for different inputs', () => {
      const hash1 = encryption.hash('value1');
      const hash2 = encryption.hash('value2');
      
      expect(hash1).not.toBe(hash2);
    });
    
    it('should be deterministic', () => {
      const value = 'consistent';
      const hashes = Array.from({ length: 10 }, () => encryption.hash(value));
      
      expect(new Set(hashes).size).toBe(1); // All identical
    });
  });
  
  describe('compareHash', () => {
    it('should return true for matching hash', () => {
      const value = 'password123';
      const hash = encryption.hash(value);
      
      expect(encryption.compareHash(value, hash)).toBe(true);
    });
    
    it('should return false for non-matching hash', () => {
      const value1 = 'password123';
      const value2 = 'password456';
      const hash = encryption.hash(value1);
      
      expect(encryption.compareHash(value2, hash)).toBe(false);
    });
  });
  
  describe('generateToken', () => {
    it('should generate random tokens', () => {
      const token1 = encryption.generateToken();
      const token2 = encryption.generateToken();
      
      expect(token1).toBeDefined();
      expect(token2).toBeDefined();
      expect(token1).not.toBe(token2);
      expect(token1.length).toBe(64); // 32 bytes = 64 hex chars
    });
    
    it('should respect custom length', () => {
      const token = encryption.generateToken(16);
      expect(token.length).toBe(32); // 16 bytes = 32 hex chars
    });
    
    it('should generate hex strings', () => {
      const token = encryption.generateToken();
      expect(/^[0-9a-f]+$/.test(token)).toBe(true);
    });
  });
  
  describe('generatePassword', () => {
    it('should generate random passwords', () => {
      const pwd1 = encryption.generatePassword();
      const pwd2 = encryption.generatePassword();
      
      expect(pwd1).toBeDefined();
      expect(pwd2).toBeDefined();
      expect(pwd1).not.toBe(pwd2);
      expect(pwd1.length).toBe(16);
    });
    
    it('should respect custom length', () => {
      const pwd = encryption.generatePassword(32);
      expect(pwd.length).toBe(32);
    });
    
    it('should contain mixed characters', () => {
      const pwd = encryption.generatePassword(100);
      
      expect(/[a-z]/.test(pwd)).toBe(true); // lowercase
      expect(/[A-Z]/.test(pwd)).toBe(true); // uppercase
      expect(/[0-9]/.test(pwd)).toBe(true); // numbers
      expect(/[!@#$%^&*]/.test(pwd)).toBe(true); // special chars
    });
  });
  
  describe('HMAC functions', () => {
    it('should create HMAC signature', () => {
      const data = 'important message';
      const signature = encryption.createHMAC(data);
      
      expect(signature).toBeDefined();
      expect(signature.length).toBe(64); // SHA-256 hex
    });
    
    it('should verify valid HMAC signature', () => {
      const data = 'test data';
      const signature = encryption.createHMAC(data);
      
      expect(encryption.verifyHMAC(data, signature)).toBe(true);
    });
    
    it('should reject invalid HMAC signature', () => {
      const data = 'original data';
      const signature = encryption.createHMAC(data);
      
      expect(encryption.verifyHMAC('tampered data', signature)).toBe(false);
    });
    
    it('should reject tampered signature', () => {
      const data = 'secure data';
      const signature = encryption.createHMAC(data);
      const tamperedSignature = signature.slice(0, -2) + 'XX';
      
      expect(encryption.verifyHMAC(data, tamperedSignature)).toBe(false);
    });
    
    it('should support custom secrets', () => {
      const data = 'test';
      const secret = 'custom-secret-key';
      
      const sig1 = encryption.createHMAC(data, secret);
      const sig2 = encryption.createHMAC(data, secret);
      
      expect(sig1).toBe(sig2);
      expect(encryption.verifyHMAC(data, sig1, secret)).toBe(true);
    });
  });
});
