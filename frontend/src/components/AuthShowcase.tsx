import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from './Logo'
import './AuthShowcase.css'

const slides = [
  { image: 'objectives.jpg', category: 'AI PROJECT PLANNING', title: 'Define project objectives.', description: 'Turn ideas into clear goals, structured milestones, and actionable tasks.', position: '50% 40%' },
  { image: 'workflow.jpg', category: 'WORKFLOW AUTOMATION', title: 'Evaluate workflow rules.', description: 'Connect triggers and actions to reduce repetitive work and keep execution moving.', position: '50% 45%' },
  { image: 'knowledge.jpg', category: 'INTELLIGENT ASSISTANT', title: 'Find answers in your project knowledge.', description: 'Bring relevant project context and information together with AI-assisted search.', position: '50% 35%' },
  { image: 'delivery.jpg', category: 'TEAM COLLABORATION', title: 'Keep your team moving forward.', description: 'Connect people, tasks, priorities, and progress in one shared workspace.', position: '50% 40%' },
]

const sequence = [slides[0], slides[3], slides[2], slides[1], slides[0]]

export function AuthShowcase() {
  const [paused, setPaused] = useState(false)
  return (
    <>
      <Link to="/" className="tf-auth-brand" aria-label="TaskForge Home">
        <Logo className="tf-auth-brand-logo" />
        <span className="tf-brand-wordmark">Task<span className="tf-brand-forge">Forge</span></span>
      </Link>
      <aside className="tf-auth-showcase" aria-label="TaskForge product showcase">
        <p className="sr-only">Illustrative photographs of project planning, workflow automation, project knowledge and team collaboration.</p>
        <div className="tf-auth-carousel" data-paused={paused}>
          <div className="tf-auth-track" aria-hidden="true">
            {sequence.map((slide, index) => (
              <div className="tf-auth-slide" key={index}>
                <img
                  src={`${import.meta.env.BASE_URL}taskforge-auth-photos/${slide.image}`}
                  alt=""
                  width={960}
                  height={1200}
                  decoding="async"
                  loading="lazy"
                  style={{ objectPosition: slide.position }}
                />
                <div className="tf-auth-photo-caption">
                  <span>{slide.category}</span>
                  <h2>{slide.title}</h2>
                  <p>{slide.description}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="tf-auth-carousel-controls">
            <span>THE INTELLIGENT WORKSPACE</span>
            <button type="button" aria-label={paused ? 'Play product showcase' : 'Pause product showcase'} onClick={() => setPaused(value => !value)}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                {paused ? <path d="M9 5l11 7-11 7z" /> : <path d="M9 5v14M15 5v14" />}
              </svg>
            </button>
          </div>
        </div>
      </aside>
    </>
  )
}
