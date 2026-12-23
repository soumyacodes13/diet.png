'use client';

import React, { createContext, useContext, useState } from 'react';
import type { ConversionOptions } from '@/utils/converter';

export interface QueueItem extends ConversionOptions {
  id: string;
  file: File;
  name: string;
  size: number;
  previewUrl: string;
  quality: number;
  status: 'idle' | 'converting' | 'success' | 'error';
  errorMessage?: string;
  convertedUrl?: string;
  convertedFileName?: string;
  convertedSize?: number;
  convertedBlob?: Blob;
  originalFile?: File;
  originalPreviewUrl?: string;
}

interface FileContextType {
  item: QueueItem | null;
  receivedFiles: File[];
  setReceivedFiles: React.Dispatch<React.SetStateAction<File[]>>;
  setItem: React.Dispatch<React.SetStateAction<QueueItem | null>>;
}

const FileContext = createContext<FileContextType | undefined>(undefined);

export function FileProvider({ children }: { children: React.ReactNode }) {
  const [item, setItem] = useState<QueueItem | null>(null);
  const [receivedFiles, setReceivedFiles] = useState<File[]>([]);
  return (
    <FileContext.Provider value={{ item, setItem, receivedFiles, setReceivedFiles }}>
      {children}
    </FileContext.Provider>
  );
}

export function useFiles() {
  const context = useContext(FileContext);
  if (!context) throw new Error('useFiles must be used within FileProvider');
  return context;
}
