import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
  fallback?: (error: Error, reset: () => void) => ReactNode
  onReset?: () => void
}

interface State {
  error: Error | null
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Reader ErrorBoundary caught an error:', error, errorInfo)
  }

  reset = () => {
    this.setState({ error: null })
    this.props.onReset?.()
  }

  render() {
    if (this.state.error) {
      if (this.props.fallback) {
        return this.props.fallback(this.state.error, this.reset)
      }
      return (
        <div className="grid h-full place-items-center bg-canvas p-8 text-center text-ink">
          <div className="max-w-md rounded-2xl border border-line bg-surface/80 p-8 shadow-xl backdrop-blur">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-danger/10 text-xl text-danger">
              ✕
            </div>
            <h3 className="mt-4 text-base font-semibold">阅读器渲染异常</h3>
            <p className="mt-2 text-xs leading-relaxed text-ink-2">
              {this.state.error.message || '未知错误'}
            </p>
            <button
              onClick={this.reset}
              className="mt-6 rounded-xl border border-accent/50 bg-accent/10 px-5 py-2 text-xs font-medium text-accent transition hover:bg-accent/20"
            >
              返回书架
            </button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
