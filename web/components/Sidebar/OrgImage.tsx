/* eslint-disable @next/next/no-img-element */
import React from 'react'
import { Container } from '@chakra-ui/react'
import { imageUrl } from '../../util/bridge'

export interface OrgImageProps {
  src: string
  file: string
}

export const OrgImage = ({ src, file }: OrgImageProps) => {
  const url = imageUrl(src, file)
  if (!url) return null
  return (
    <Container my={4} position="relative">
      <img alt="" src={url} />
    </Container>
  )
}
