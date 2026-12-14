// src/components/Logo.tsx
import logo from '../assets/taskforge-fox.png'

export function Logo({ className = "size-20" }: { className?: string }) {
  return (
    <img
      src={logo}
      alt="TaskForge fox logo"
      className={`object-contain ${className}`}
    />
  )
}
