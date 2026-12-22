import React from 'react';
import { Zap } from 'lucide-react';

interface AnimatedBackgroundProps {
  focusMode?: boolean;
}

const RISING_PARTICLES = [
  { start: '10%', top: '78%', size: 4, dur: '8s', delay: '0s' },
  { start: '24%', top: '86%', size: 3, dur: '11s', delay: '2s' },
  { start: '40%', top: '72%', size: 3, dur: '9.5s', delay: '4s' },
  { start: '62%', top: '84%', size: 4, dur: '10s', delay: '1s' },
  { start: '78%', top: '74%', size: 3, dur: '8.5s', delay: '3s' },
  { start: '90%', top: '82%', size: 4, dur: '12s', delay: '0.5s' },
];

export const AnimatedBackground: React.FC<AnimatedBackgroundProps> = ({ focusMode = false }) => {
  return (
    <div
      className={`fixed inset-0 -z-10 overflow-hidden pointer-events-none select-none bg-[#07130F] transition-opacity duration-500 ${
        focusMode ? 'opacity-35' : 'opacity-100'
      }`}
      aria-hidden="true"
    >
      {/* Crisp subtle grid */}
      <div className="absolute inset-0 saree-grid-bg" />

      {/* Zero-blur fast radial gradient auras */}
      <div className="saree-aura-top absolute -top-24 start-1/2 w-[1100px] h-[540px]" />
      <div className="saree-aura-bottom absolute inset-0" />

      {/* Pure CSS 3D Floating Wireframe Cube (Left side) */}
      <div className="hidden lg:block saree-3d-scene saree-float absolute top-[22%] start-[7%] w-20 h-20 opacity-70">
        <div className="saree-preserve-3d saree-cube-spin relative w-full h-full">
          {[
            'translateZ(40px)',
            'rotateY(180deg) translateZ(40px)',
            'rotateY(90deg) translateZ(40px)',
            'rotateY(-90deg) translateZ(40px)',
            'rotateX(90deg) translateZ(40px)',
            'rotateX(-90deg) translateZ(40px)',
          ].map((transform, i) => (
            <div
              key={i}
              className="absolute inset-0 rounded-lg border border-[#22C55E]/40 bg-[#22C55E]/[0.05]"
              style={{ transform }}
            />
          ))}
        </div>
      </div>

      {/* Pure CSS 3D Rotating Octa/Diamond Prism (Right side) */}
      <div className="hidden lg:block saree-3d-scene saree-float-slow absolute top-[32%] end-[8%] w-16 h-16 opacity-65">
        <div className="saree-preserve-3d saree-diamond-spin relative w-full h-full">
          <div
            className="absolute inset-0 rounded-md border border-[#86EFAC]/45 bg-[#86EFAC]/[0.06]"
            style={{ transform: 'translateZ(26px)' }}
          />
          <div
            className="absolute inset-0 rounded-md border border-[#22C55E]/40 bg-[#22C55E]/[0.05]"
            style={{ transform: 'rotateY(180deg) translateZ(26px)' }}
          />
          <div
            className="absolute inset-0 rounded-md border border-[#22C55E]/35 bg-[#122A20]/30"
            style={{ transform: 'rotateY(90deg) translateZ(26px)' }}
          />
          <div
            className="absolute inset-0 rounded-md border border-[#86EFAC]/35 bg-[#122A20]/30"
            style={{ transform: 'rotateY(-90deg) translateZ(26px)' }}
          />
        </div>
      </div>

      {/* Subtle CSS rising emerald particles */}
      {RISING_PARTICLES.map((p, idx) => (
        <span
          key={idx}
          className="saree-particle absolute rounded-full bg-[#86EFAC]"
          style={
            {
              insetInlineStart: p.start,
              top: p.top,
              width: `${p.size}px`,
              height: `${p.size}px`,
              '--dur': p.dur,
              '--delay': p.delay,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
};

/* Compact 3D Gyroscope Emblem rendered right above the hero title */
export const Hero3DEmblem: React.FC = () => {
  return (
    <div
      className="saree-3d-scene relative mx-auto w-24 h-24 flex items-center justify-center"
      aria-hidden="true"
    >
      <div className="saree-preserve-3d relative w-full h-full flex items-center justify-center">
        {/* Outer spinning 3D ring */}
        <div className="saree-ring-a absolute inset-0 rounded-full border-2 border-[#22C55E]/45 border-t-[#86EFAC]" />
        {/* Inner counter-spinning 3D ring */}
        <div className="saree-ring-b absolute inset-2.5 rounded-full border border-[#86EFAC]/35 border-b-[#22C55E]" />
        {/* Floating emerald core */}
        <div className="saree-float relative w-11 h-11 rounded-2xl bg-gradient-to-br from-[#1b4332] to-[#0D1F17] border border-[#22C55E]/55 flex items-center justify-center shadow-[0_0_24px_-4px_rgba(34,197,94,0.65)]">
          <Zap className="w-5 h-5 text-[#86EFAC]" fill="#22C55E" />
        </div>
      </div>
    </div>
  );
};
