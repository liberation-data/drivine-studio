import { describe, expect, it } from 'vitest'
import { chooseTool, qualifiedImage, usualTool } from './containerTool'
import type { ToolHere } from './containerTool'

const none: ToolHere = { installed: false, engine: false, podman: false, studio: 0 }
const up: ToolHere = { installed: true, engine: true, podman: false, studio: 0 }
const down: ToolHere = { installed: true, engine: false, podman: false, studio: 0 }

describe('which container tool the studio uses (#193)', () => {
  it('is the one the Containers setting names', () => {
    expect(chooseTool({ docker: up, podman: up }, 'linux', 'docker')).toBe('docker')
    expect(chooseTool({ docker: up, podman: none }, 'darwin', 'podman')).toBe('podman')
  })

  it('is Podman where docker is Podman under Docker\'s name', () => {
    expect(chooseTool({ docker: { ...up, podman: true }, podman: up }, 'darwin', 'auto')).toBe('podman')
  })

  it('is the one that keeps the studio\'s containers, so none it made is lost', () => {
    expect(chooseTool({ docker: { ...up, studio: 2 }, podman: up }, 'linux', 'auto')).toBe('docker')
    expect(chooseTool({ docker: up, podman: { ...down, studio: 1 } }, 'darwin', 'auto')).toBe('podman')
    // Both keep some: the one whose engine answers.
    expect(chooseTool({ docker: { ...down, studio: 1 }, podman: { ...up, studio: 1 } }, 'darwin', 'auto')).toBe('podman')
  })

  it('is the one whose engine answers: Docker installed with its daemon stopped, beside Podman, is Podman', () => {
    expect(chooseTool({ docker: down, podman: up }, 'darwin', 'auto')).toBe('podman')
    expect(chooseTool({ docker: up, podman: down }, 'linux', 'auto')).toBe('docker')
  })

  it('is the usual one where both answer, or neither: Podman on Linux, Docker elsewhere', () => {
    expect(chooseTool({ docker: up, podman: up }, 'linux', 'auto')).toBe('podman')
    expect(chooseTool({ docker: up, podman: up }, 'darwin', 'auto')).toBe('docker')
    expect(chooseTool({ docker: up, podman: up }, 'win32', 'auto')).toBe('docker')
    expect(chooseTool({ docker: down, podman: down }, 'linux', 'auto')).toBe('podman')
    expect(usualTool('linux')).toBe('podman')
  })

  it('is the one installed where neither answers, and Docker where neither is installed', () => {
    expect(chooseTool({ docker: none, podman: down }, 'darwin', 'auto')).toBe('podman')
    expect(chooseTool({ docker: down, podman: none }, 'linux', 'auto')).toBe('docker')
    expect(chooseTool({ docker: none, podman: none }, 'linux', 'auto')).toBe('docker')
  })
})

describe('an image\'s name as a tool pulls it', () => {
  it('is as written for Docker', () => {
    expect(qualifiedImage('docker', 'postgres:16')).toBe('postgres:16')
  })

  it('is whole for Podman, Docker Hub\'s where it names no registry', () => {
    expect(qualifiedImage('podman', 'postgres:16')).toBe('docker.io/library/postgres:16')
    expect(qualifiedImage('podman', 'pgvector/pgvector:pg16')).toBe('docker.io/pgvector/pgvector:pg16')
    expect(qualifiedImage('podman', 'gvenzl/oracle-free:23-slim-faststart')).toBe('docker.io/gvenzl/oracle-free:23-slim-faststart')
    for (const whole of ['docker.io/library/postgres:16', 'ghcr.io/x/y:1', 'localhost/mine:1', 'registry:5000/x:1']) {
      expect(qualifiedImage('podman', whole)).toBe(whole)
    }
  })
})
