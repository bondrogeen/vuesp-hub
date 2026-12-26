import type { IVoiceActiveSession } from '@root/shared/voiceProfiles.ts';

export interface IVoiceSessionRegistry {
  add(session: IVoiceActiveSession, close: () => void): void;
  update(session: IVoiceActiveSession): void;
  remove(sessionId: string): void;
  list(): IVoiceActiveSession[];
  hasEndpoint(endpointId: string): boolean;
  closeEndpoint(endpointId: string): void;
  closeAll(): void;
}

interface ISessionEntry {
  session: IVoiceActiveSession;
  close: () => void;
}

/**
 * In-memory registry of active `/ws/voice` sessions. One endpoint can have at
 * most one active session: adding a new session for the same endpoint closes
 * the previous one first.
 */
export const createVoiceSessionRegistry = (): IVoiceSessionRegistry => {
  const entries = new Map<string, ISessionEntry>();
  const closeEntries = (list: ISessionEntry[]): void => {
    for (const entry of list) {
      try {
        entry.close();
      } catch {
        // The session may already be closed.
      }
    }
  };
  return {
    add(session, close) {
      const existing = [...entries.values()].filter(entry => entry.session.endpointId === session.endpointId);
      for (const entry of existing) entries.delete(entry.session.sessionId);
      closeEntries(existing);
      entries.set(session.sessionId, { session, close });
    },
    update(session) {
      const entry = entries.get(session.sessionId);
      if (!entry) return;
      entries.set(session.sessionId, { ...entry, session });
    },
    remove(sessionId) {
      entries.delete(sessionId);
    },
    list() {
      return [...entries.values()].map(entry => structuredClone(entry.session));
    },
    hasEndpoint(endpointId) {
      return [...entries.values()].some(entry => entry.session.endpointId === endpointId);
    },
    closeEndpoint(endpointId) {
      const existing = [...entries.values()].filter(entry => entry.session.endpointId === endpointId);
      for (const entry of existing) entries.delete(entry.session.sessionId);
      closeEntries(existing);
    },
    closeAll() {
      const all = [...entries.values()];
      entries.clear();
      closeEntries(all);
    },
  };
};
