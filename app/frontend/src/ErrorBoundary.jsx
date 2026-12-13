import React from "react";

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("ErrorBoundary caught:", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{
          padding: "40px", fontFamily: "monospace", fontSize: "14px",
          background: "#fef2f2", color: "#991b1b", minHeight: "100vh",
          whiteSpace: "pre-wrap", overflow: "auto"
        }}>
          <h2>Application Error</h2>
          <p>Something went wrong rendering the UI.</p>
          <pre style={{ marginTop: "16px", background: "#fff5f5", padding: "16px", borderRadius: "8px", border: "1px solid #fecaca" }}>
            {this.state.error.stack || this.state.error.message || String(this.state.error)}
          </pre>
          <button onClick={() => window.location.reload()} style={{
            marginTop: "16px", padding: "8px 24px", background: "#ef4444",
            color: "white", border: "none", borderRadius: "6px", cursor: "pointer", fontSize: "14px"
          }}>
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
