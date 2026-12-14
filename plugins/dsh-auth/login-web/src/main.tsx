import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Button, Card, Input } from './ui'
import './style.css'

const fields = z.object({
  username: z.string().trim().min(1, '请输入账号').max(256, '账号过长'),
  password: z.string().min(1, '请输入密码').max(4096, '密码过长'),
})
const result = z.object({ code: z.number(), msg: z.string(), data: z.object({ token: z.string().min(1).max(4096) }).optional() })
const loginUrl = document.querySelector<HTMLMetaElement>('meta[name="iam-login-url"]')?.content

function Login() {
  const [error, setError] = useState(() => {
    const result = new URLSearchParams(location.search).get('error')
    if (result === 'ticket') return '登录凭据无效或已过期，请重新登录。'
    if (result === 'unavailable') return '暂时无法进入工作区，请稍后重试。'
    return ''
  })
  const [redirecting, setRedirecting] = useState(false)
  const { register, handleSubmit, formState } = useForm<z.infer<typeof fields>>({ resolver: zodResolver(fields) })
  const busy = formState.isSubmitting || redirecting

  async function submit(values: z.infer<typeof fields>) {
    setError('')
    try {
      if (!loginUrl) throw new Error('Missing IAM endpoint')
      const response = await fetch(loginUrl, {
        method: 'POST', credentials: 'omit', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(values), signal: AbortSignal.timeout(10000),
      })
      const reply = result.safeParse(await response.json())
      if (!reply.success) throw new Error('Invalid login response')
      if (response.status !== 200 || reply.data.code !== 0 || !reply.data.data) {
        setError(reply.data.code === 0 ? '未取得登录凭据，请重试。' : reply.data.msg || '登录失败，请检查账号和密码。')
        return
      }
      setRedirecting(true)
      location.replace('/auth/callback?' + new URLSearchParams({ token: reply.data.data.token }))
    } catch {
      setError('暂时无法连接登录服务，请稍后重试。')
    }
  }

  return <main><Card aria-labelledby="heading">
    <h1 id="heading">登录 DSH</h1>
    <form noValidate onSubmit={handleSubmit(submit)}>
      <div className="field">
        <label htmlFor="username">账号</label>
        <Input id="username" autoComplete="username" readOnly={busy} aria-invalid={!!formState.errors.username}
          aria-describedby={formState.errors.username ? 'username-error' : undefined} {...register('username')} />
        {formState.errors.username && <p id="username-error" className="error">{formState.errors.username.message}</p>}
      </div>
      <div className="field">
        <label htmlFor="password">密码</label>
        <Input id="password" type="password" autoComplete="current-password" readOnly={busy} aria-invalid={!!formState.errors.password}
          aria-describedby={formState.errors.password ? 'password-error' : undefined} {...register('password')} />
        {formState.errors.password && <p id="password-error" className="error">{formState.errors.password.message}</p>}
      </div>
      {error && <p className="error alert" role="alert">{error}</p>}
      <Button type="submit" disabled={busy} aria-busy={busy}>{busy ? '正在登录…' : '登录'}</Button>
    </form>
  </Card></main>
}

createRoot(document.getElementById('root')!).render(<Login />)
