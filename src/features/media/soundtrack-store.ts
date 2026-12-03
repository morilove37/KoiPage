import { create } from "zustand";
import { nextTrackIndex, type GameMedia } from "./model";

type Soundtrack = {
  tracks: GameMedia[];
  index: number;
  request: number;
  pauseVersion: number;
  playPauseVersion: number;
  videoVersion: number;
  toggleVersion: number;
  playing: boolean;
  loop: boolean;
  play: (tracks: GameMedia[], index: number) => void;
  step: (direction: -1 | 1) => void;
  pause: () => void;
  close: () => void;
  togglePlayback: () => void;
  setPlaying: (playing: boolean) => void;
  toggleLoop: () => void;
  stopVideo: () => void;
  remove: (id: number) => void;
};

export const useSoundtrack = create<Soundtrack>((set) => ({
  tracks: [],
  index: -1,
  request: 0,
  pauseVersion: 0,
  playPauseVersion: 0,
  videoVersion: 0,
  toggleVersion: 0,
  playing: false,
  loop: false,
  play: (tracks, index) => set((state) => ({
    tracks, index, request: state.request + 1, playPauseVersion: state.pauseVersion,
  })),
  step: (direction) => set((state) => {
    const index = nextTrackIndex(state.index, state.tracks.length, direction, state.loop);
    return index === null ? state : { index, request: state.request + 1, playPauseVersion: state.pauseVersion };
  }),
  pause: () => set((state) => ({ pauseVersion: state.pauseVersion + 1 })),
  close: () => set({ tracks: [], index: -1, playing: false }),
  togglePlayback: () => set((state) => ({ toggleVersion: state.toggleVersion + 1 })),
  setPlaying: (playing) => set({ playing }),
  toggleLoop: () => set((state) => ({ loop: !state.loop })),
  stopVideo: () => set((state) => ({ videoVersion: state.videoVersion + 1 })),
  remove: (id) => set((state) => {
    const playing = state.tracks[state.index];
    if (!playing) return state;
    if (playing.id === id) return { tracks: [], index: -1, playing: false };
    const tracks = state.tracks.filter((item) => item.id !== id);
    return { tracks, index: tracks.indexOf(playing) };
  }),
}));

