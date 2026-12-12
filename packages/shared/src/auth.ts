import { z } from 'zod';

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(200);

export const signupInput = z.object({
  email: emailSchema,
  password: passwordSchema,
});
export type SignupInput = z.infer<typeof signupInput>;

export const loginInput = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginInput>;

export const deleteAccountInput = z.object({
  password: z.string().min(1).max(200),
});
export type DeleteAccountInput = z.infer<typeof deleteAccountInput>;

export const changePasswordInput = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordInput>;

export interface UserDTO {
  id: string;
  email: string;
  createdAt: string;
}

export interface UsageDTO {
  chatsToday: number;
  chatLimit: number;
  uploadsToday: number;
  uploadLimit: number;
}

export interface MeDTO {
  user: UserDTO;
  usage: UsageDTO;
  provider: { name: 'gemini' | 'ollama'; privacyNote: string };
}
