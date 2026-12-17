import { apiClient } from './api';
import { shrinkPhotos } from './photoUpload';
import { audioFileName } from '../lib/speech';

/** AI for the food logger only: describe a meal, or photograph it. */

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LogChatResponse {
  done: boolean;
  reply: string;
  items?: ParsedMealItem[];
}

export interface ParsedMealItem {
  name: string;
  quantity: number;
  unit: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
}

export const aiService = {
  async logChat(
    message: string,
    history: ChatMessage[],
    mealType: string,
    images?: File[]
  ): Promise<LogChatResponse> {
    if (images && images.length > 0) {
      if (images.length > 5) throw new Error('A maximum of 5 photos is allowed');
      const form = new FormData();
      form.append('message', message);
      form.append('history', JSON.stringify(history));
      form.append('mealType', mealType);
      // Shrunk on the phone first: Vercel 413s raw phone photos (photoUpload.ts).
      (await shrinkPhotos(images, { maxDimension: 1600 })).forEach((f) => form.append('photos', f, f.name));
      const response = await apiClient.postForm<LogChatResponse>('/ai/log-chat', form);
      if (!response.data) throw new Error(response.message || 'No response from AI');
      return response.data;
    }

    const response = await apiClient.post<LogChatResponse>('/ai/log-chat', {
      message,
      history,
      mealType,
    });
    if (!response.data) throw new Error(response.message || 'No response from AI');
    return response.data;
  },

  async logPhoto(
    mealType: string,
    images: File[]
  ): Promise<LogChatResponse> {
    if (!images.length) throw new Error('At least one photo is required');
    if (images.length > 5) throw new Error('A maximum of 5 photos is allowed');

    const form = new FormData();
    form.append('mealType', mealType);
    // Shrunk on the phone first: Vercel 413s raw phone photos (photoUpload.ts).
    (await shrinkPhotos(images, { maxDimension: 1600 })).forEach((f) => form.append('photos', f, f.name));

    const response = await apiClient.postForm<LogChatResponse>('/ai/log-photo', form);
    if (!response.data) throw new Error(response.message || 'No response from AI');
    return response.data;
  },

  async logFromDescription(description: string, mealType: string): Promise<ParsedMealItem[]> {
    const response = await apiClient.post<{ items: ParsedMealItem[] }>('/ai/log-from-description', {
      description,
      mealType,
    });
    if (!response.data?.items) throw new Error(response.message || 'Failed to parse meal');
    return response.data.items;
  },

  /** One short follow-up in Diana's voice. The ElevenLabs key stays on
   *  the backend; missing config/failure throws and the caller falls
   *  back to the best browser voice. */
  async questionVoice(text: string): Promise<{ audio: Blob; model: string }> {
    const result = await apiClient.postBlobResponse('/ai/question-voice', { text });
    return { audio: result.audio, model: result.headers.get('x-sazon-voice-model') || '' };
  },

  /** Voice clip to text (ElevenLabs Scribe on the backend). The server
   *  keeps nothing; failure throws so the caller can try browser voice. */
  async transcribe(audio: Blob, durationMs?: number): Promise<string> {
    const form = new FormData();
    form.append('audio', audio, audioFileName(audio.type));
    if (durationMs) form.append('durationMs', String(Math.round(durationMs)));
    const response = await apiClient.postForm<{ text: string }>('/ai/transcribe', form);
    return (response.data?.text ?? '').trim();
  },
};
