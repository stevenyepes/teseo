import { createContext, type ReactNode, use, useState } from 'react';
import { Modal } from 'react-native';

import { CaptureSheet } from '@/features/capture/capture-sheet';

const CaptureContext = createContext<() => void>(() => {});

/** Opens the New idea capture from anywhere in the shell (FAB, rail). */
export function useOpenCapture() {
  return use(CaptureContext);
}

/** Holds the New idea sheet. The sheet mounts on open, so each capture starts empty. */
export function CaptureProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <CaptureContext value={() => setOpen(true)}>
      {children}
      <Modal
        visible={open}
        transparent
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setOpen(false)}>
        {open && <CaptureSheet onClose={() => setOpen(false)} />}
      </Modal>
    </CaptureContext>
  );
}
