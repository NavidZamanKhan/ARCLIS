import { useCallback, useEffect, useRef, useState } from 'react';

import { createProject } from './projectFiles.js';
import {
  createWorkspaceSaver, decodeWorkspaceRecord, openWorkspaceStorage, projectStorage, readWorkspaceDraft, saveConflict, saveUnavailable,
} from './workspaceStorage.js';

const emptyProject = () => createProject(1, { empty: true });

export function useWorkspaceProject(storageProfile = projectStorage, createInitial = emptyProject, readLive = null) {
  const [project, setProject] = useState(createInitial);
  const currentProject = useRef(project);
  const buffers = useRef(new Map());
  const liveReader = useRef(readLive);
  liveReader.current = readLive;
  const editListeners = useRef(new Set());
  const userTouched = useRef(false);
  const saver = useRef(null);
  const [modified, setModified] = useState(new Set());
  const modifiedRef = useRef(modified);
  const [loading, setLoading] = useState(() => typeof indexedDB !== 'undefined');
  const [storageIssue, setStorageIssue] = useState(() => typeof indexedDB === 'undefined' ? saveUnavailable : '');

  const readContent = useCallback((file) => {
    if (!file) return '';
    const live = liveReader.current?.(file.id);
    if (typeof live === 'string') return live;
    return buffers.current.get(file.id) ?? file.content;
  }, []);

  const cacheBuffers = useCallback((entries) => {
    if (!entries) return;
    for (const [id, content] of entries) {
      if (typeof content === 'string') buffers.current.set(id, content);
    }
  }, []);

  const subscribeEdits = useCallback((listener) => {
    editListeners.current.add(listener);
    return () => { editListeners.current.delete(listener); };
  }, []);

  const notifyEdits = useCallback((id) => {
    for (const listener of editListeners.current) listener(id);
  }, []);

  const snapshot = useCallback(() => ({
    ...currentProject.current,
    entries: currentProject.current.entries.map((entry) => {
      if (entry.kind !== 'file') return entry;
      const live = readContent(entry);
      return live === entry.content ? entry : { ...entry, content: live };
    }),
  }), [readContent]);

  useEffect(() => {
    if (typeof indexedDB === 'undefined') return undefined;
    let disposed = false;
    let storage;

    async function load() {
      const draft = readWorkspaceDraft(storageProfile);
      try {
        storage = await openWorkspaceStorage(storageProfile.recordKey);
        if (disposed) { storage.close(); return; }
        const saved = decodeWorkspaceRecord(await storage.read(), storageProfile.restore);
        if (disposed) return;
        const changedElsewhere = draft && draft.revision !== saved.revision && draft.inFlight !== saved.revision;
        const alreadySaved = changedElsewhere && JSON.stringify(draft.project) === JSON.stringify(saved.project);
        const recovery = alreadySaved ? null : draft;
        const conflict = Boolean(changedElsewhere && recovery);
        const restored = recovery?.project ?? saved.project;
        if (restored && !userTouched.current) {
          currentProject.current = restored;
          setProject(restored);
        }
        if (conflict) setStorageIssue(saveConflict);
        saver.current = createWorkspaceSaver(storage, saved.revision, snapshot, (message) => {
          if (!disposed) setStorageIssue(message);
        }, conflict, storageProfile.draftKey);
        if (recovery || userTouched.current) saver.current.schedule();
      } catch {
        storage?.close();
        if (disposed) return;
        if (draft && !userTouched.current) {
          currentProject.current = draft.project;
          setProject(draft.project);
        }
        setStorageIssue(saveUnavailable);
      } finally {
        if (!disposed) setLoading(false);
      }
    }

    function protect() { saver.current?.protect(); }
    function visibilityChanged() {
      if (document.visibilityState === 'hidden') protect();
    }

    void load();
    window.addEventListener('pagehide', protect);
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      disposed = true;
      window.removeEventListener('pagehide', protect);
      document.removeEventListener('visibilitychange', visibilityChanged);
      if (saver.current) saver.current.close();
      else storage?.close();
      saver.current = null;
    };
  }, [snapshot, storageProfile]);

  const markFile = useCallback((id, dirty, content) => {
    userTouched.current = true;
    if (typeof content === 'string') buffers.current.set(id, content);
    else buffers.current.delete(id);
    if (modifiedRef.current.has(id) !== dirty) {
      const next = new Set(modifiedRef.current);
      if (dirty) next.add(id);
      else next.delete(id);
      modifiedRef.current = next;
      setModified(next);
    }
    saver.current?.schedule();
    notifyEdits(id);
  }, [notifyEdits]);

  const updateProject = useCallback((change) => {
    const previous = currentProject.current;
    const next = change(previous);
    if (previous === next) return;
    userTouched.current = true;
    if (previous.entries !== next.entries) {
      const ids = new Set(next.entries.map((entry) => entry.id));
      for (const id of buffers.current.keys()) if (!ids.has(id)) buffers.current.delete(id);
      let changed = false;
      const filtered = new Set();
      for (const id of modifiedRef.current) {
        if (ids.has(id)) filtered.add(id);
        else changed = true;
      }
      if (changed) {
        modifiedRef.current = filtered;
        setModified(filtered);
      }
    }
    currentProject.current = next;
    setProject(next);
    saver.current?.schedule();
  }, []);

  const saveNow = useCallback(() => saver.current?.protect(), []);

  return {
    project, currentProject, modified, readContent, markFile, updateProject, loading, storageIssue,
    saveNow, subscribeEdits, notifyEdits, cacheBuffers,
  };
}
